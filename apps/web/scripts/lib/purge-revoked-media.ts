/**
 * HERO-19 ops helpers: list → Storage API remove → complete exact successes.
 * Physical deletes must go through the Storage API against the quarantine key
 * (or both original + quarantine when quarantine never completed), never SQL
 * on storage.objects.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type DueRevokedMediaRow = {
  event_id: string | null;
  media_asset_id: string | null;
  storage_bucket: string;
  storage_path: string;
  secondary_storage_bucket: string | null;
  secondary_storage_path: string | null;
  quarantine_status: "pending" | "done" | null;
  taken_down_at: string;
  reinstate_deadline_at: string;
  source: string;
};

export type PurgeFailure = {
  event_id: string | null;
  storage_bucket: string;
  storage_path: string;
  source: string;
  error: string;
};

export type PurgeBatchResult = {
  listed: DueRevokedMediaRow[];
  removedPaths: { bucket: string; path: string; event_id: string | null }[];
  completedEventIds: string[];
  completedCount: number;
  failures: PurgeFailure[];
  skippedLive: DueRevokedMediaRow[];
};

/**
 * Refuse to delete a path that is currently approved/ready, or that belongs to
 * any asset that is non-removed on both moderation_status and status.
 * Quarantine keys (media-private/quarantine/…) are not media_assets paths.
 */
async function isUnsafePurgePath(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<boolean> {
  if (path.startsWith("quarantine/")) {
    return false;
  }

  const live = await admin
    .from("media_assets")
    .select("id")
    .eq("storage_bucket", bucket)
    .eq("storage_path", path)
    .eq("moderation_status", "approved")
    .eq("status", "ready")
    .limit(1);
  if (live.error) {
    throw new Error(`live-path guard failed: ${live.error.message}`);
  }
  if ((live.data?.length ?? 0) > 0) {
    return true;
  }

  const nonRemoved = await admin
    .from("media_assets")
    .select("id")
    .eq("storage_bucket", bucket)
    .eq("storage_path", path)
    .neq("moderation_status", "removed")
    .neq("status", "removed")
    .limit(1);
  if (nonRemoved.error) {
    throw new Error(`non-removed path guard failed: ${nonRemoved.error.message}`);
  }
  return (nonRemoved.data?.length ?? 0) > 0;
}

function splitObjectPath(path: string): { parent: string; name: string } {
  const idx = path.lastIndexOf("/");
  if (idx < 0) {
    return { parent: "", name: path };
  }
  return { parent: path.slice(0, idx), name: path.slice(idx + 1) };
}

/** True when the Storage API lists the object under the given key. */
export async function storageObjectListed(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<boolean> {
  const { parent, name } = splitObjectPath(path); // used by list/absent helpers
  const listed = await admin.storage.from(bucket).list(parent, {
    search: name,
    limit: 100,
  });
  if (listed.error) {
    throw new Error(
      `storage list failed for ${bucket}: ${listed.error.message}`,
    );
  }
  return (listed.data ?? []).some((obj) => obj.name === name);
}

/** True when Storage no longer lists the object. */
export async function storageObjectAbsent(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<boolean> {
  return !(await storageObjectListed(admin, bucket, path));
}

/**
 * True when Storage download fails (object missing / NoSuchKey).
 * Used with list absence to confirm physical purge.
 */
export async function storageObjectDownloadFails(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<boolean> {
  const downloaded = await admin.storage.from(bucket).download(path);
  return Boolean(downloaded.error) || !downloaded.data;
}

async function removeAndConfirmAbsent(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<void> {
  if (!(await storageObjectListed(admin, bucket, path))) {
    const gone = await storageObjectDownloadFails(admin, bucket, path);
    if (gone) {
      return;
    }
  }

  const del = await admin.storage.from(bucket).remove([path]);
  if (del.error) {
    throw new Error(del.error.message);
  }

  const stillListed = await storageObjectListed(admin, bucket, path);
  const downloadStillWorks = !(await storageObjectDownloadFails(
    admin,
    bucket,
    path,
  ));
  if (stillListed || downloadStillWorks) {
    throw new Error(
      "storage remove left object present (list or download still succeeds)",
    );
  }
}

export async function listRevokedMediaDueForPurge(
  admin: SupabaseClient,
  limit: number,
): Promise<DueRevokedMediaRow[]> {
  const listed = await admin.rpc("list_revoked_media_due_for_purge", {
    p_limit: limit,
  });
  if (listed.error) {
    throw new Error(
      `list_revoked_media_due_for_purge failed: ${listed.error.message}`,
    );
  }
  return (listed.data ?? []) as DueRevokedMediaRow[];
}

async function claimPurgeLease(
  admin: SupabaseClient,
  eventId: string,
): Promise<string> {
  const claimed = await admin.rpc("claim_media_storage_op", {
    p_event_id: eventId,
    p_op: "purge",
    p_ttl_seconds: 300,
  });
  if (claimed.error) {
    throw new Error(`claim_media_storage_op(purge) failed: ${claimed.error.message}`);
  }
  if (typeof claimed.data !== "string" || !claimed.data) {
    throw new Error("claim_media_storage_op(purge) returned no lease token");
  }
  return claimed.data;
}

async function validatePurgeLease(
  admin: SupabaseClient,
  eventId: string,
  leaseToken: string,
): Promise<void> {
  const validated = await admin.rpc("validate_media_storage_lease", {
    p_event_id: eventId,
    p_op: "purge",
    p_lease_token: leaseToken,
  });
  if (validated.error) {
    throw new Error(
      `validate_media_storage_lease(purge) failed: ${validated.error.message}`,
    );
  }
  if (validated.data !== true) {
    throw new Error("storage purge lease invalid or expired");
  }
}

async function releasePurgeLease(
  admin: SupabaseClient,
  eventId: string,
  leaseToken: string,
): Promise<void> {
  const released = await admin.rpc("release_media_storage_op", {
    p_event_id: eventId,
    p_lease_token: leaseToken,
  });
  if (released.error) {
    console.error(`release_media_storage_op failed: ${released.error.message}`);
  }
}

async function completePurgeWithLease(
  admin: SupabaseClient,
  eventId: string,
  leaseToken: string,
): Promise<boolean> {
  const marked = await admin.rpc("complete_revoked_media_purge", {
    p_event_id: eventId,
    p_lease_token: leaseToken,
  });
  if (marked.error) {
    throw new Error(
      `complete_revoked_media_purge failed: ${marked.error.message}`,
    );
  }
  return marked.data === true;
}

/**
 * Process one listed batch: claim purge lease → Storage API remove of the
 * quarantine key (or both original + quarantine when not confirmed done) with
 * lease re-validation before each remove → complete with the matching token.
 * Never re-lists for completion. Does not mark failures complete.
 */
export async function purgeRevokedMediaBatch(
  admin: SupabaseClient,
  rows: DueRevokedMediaRow[],
  options: { dryRun?: boolean } = {},
): Promise<PurgeBatchResult> {
  const dryRun = options.dryRun === true;
  const removedPaths: PurgeBatchResult["removedPaths"] = [];
  const completedEventIds: string[] = [];
  const failures: PurgeFailure[] = [];
  const skippedLive: DueRevokedMediaRow[] = [];
  let completedCount = 0;

  for (const row of rows) {
    if (dryRun) {
      continue;
    }

    if (!row.event_id) {
      failures.push({
        event_id: null,
        storage_bucket: row.storage_bucket,
        storage_path: row.storage_path,
        source: row.source,
        error: "purge row missing event_id",
      });
      continue;
    }

    let leaseToken: string;
    try {
      leaseToken = await claimPurgeLease(admin, row.event_id);
    } catch (err) {
      failures.push({
        event_id: row.event_id,
        storage_bucket: row.storage_bucket,
        storage_path: row.storage_path,
        source: row.source,
        error: err instanceof Error ? err.message : "purge lease claim failed",
      });
      continue;
    }

    if (!row.storage_path) {
      try {
        if (await completePurgeWithLease(admin, row.event_id, leaseToken)) {
          completedEventIds.push(row.event_id);
          completedCount += 1;
        } else {
          throw new Error("complete_revoked_media_purge returned false");
        }
      } catch (err) {
        failures.push({
          event_id: row.event_id,
          storage_bucket: row.storage_bucket,
          storage_path: row.storage_path,
          source: row.source,
          error: err instanceof Error ? err.message : "pathless purge complete failed",
        });
        await releasePurgeLease(admin, row.event_id, leaseToken);
      }
      continue;
    }

    if (await isUnsafePurgePath(admin, row.storage_bucket, row.storage_path)) {
      skippedLive.push(row);
      failures.push({
        event_id: row.event_id,
        storage_bucket: row.storage_bucket,
        storage_path: row.storage_path,
        source: row.source,
        error: "refusing to delete live approved/ready media path",
      });
      await releasePurgeLease(admin, row.event_id, leaseToken);
      continue;
    }

    try {
      await validatePurgeLease(admin, row.event_id, leaseToken);
      await removeAndConfirmAbsent(
        admin,
        row.storage_bucket,
        row.storage_path,
      );
      removedPaths.push({
        bucket: row.storage_bucket,
        path: row.storage_path,
        event_id: row.event_id,
      });

      // Pending quarantine: also delete the predetermined quarantine key.
      if (
        row.quarantine_status !== "done" &&
        row.secondary_storage_bucket &&
        row.secondary_storage_path
      ) {
        if (
          await isUnsafePurgePath(
            admin,
            row.secondary_storage_bucket,
            row.secondary_storage_path,
          )
        ) {
          throw new Error(
            "refusing to delete live approved/ready media path (secondary)",
          );
        }
        await validatePurgeLease(admin, row.event_id, leaseToken);
        await removeAndConfirmAbsent(
          admin,
          row.secondary_storage_bucket,
          row.secondary_storage_path,
        );
        removedPaths.push({
          bucket: row.secondary_storage_bucket,
          path: row.secondary_storage_path,
          event_id: row.event_id,
        });
      }

      if (!(await completePurgeWithLease(admin, row.event_id, leaseToken))) {
        throw new Error("complete_revoked_media_purge returned false");
      }
      completedEventIds.push(row.event_id);
      completedCount += 1;
    } catch (err) {
      failures.push({
        event_id: row.event_id,
        storage_bucket: row.storage_bucket,
        storage_path: row.storage_path,
        source: row.source,
        error: err instanceof Error ? err.message : "unknown purge failure",
      });
      await releasePurgeLease(admin, row.event_id, leaseToken);
    }
  }

  return {
    listed: rows,
    removedPaths,
    completedEventIds,
    completedCount,
    failures,
    skippedLive,
  };
}

/**
 * Drain due items in limit-sized batches. Completes only per-batch successes.
 * Returns aggregate failures; caller should exit non-zero when failures exist.
 */
export async function purgeAllRevokedMediaDue(
  admin: SupabaseClient,
  options: { limit?: number; dryRun?: boolean; maxBatches?: number } = {},
): Promise<{
  batches: PurgeBatchResult[];
  totalRemoved: number;
  totalCompletedEvents: number;
  failures: PurgeFailure[];
}> {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  const maxBatches = options.maxBatches ?? 1000;
  const batches: PurgeBatchResult[] = [];
  const failures: PurgeFailure[] = [];
  let totalRemoved = 0;
  let totalCompletedEvents = 0;

  for (let i = 0; i < maxBatches; i += 1) {
    const rows = await listRevokedMediaDueForPurge(admin, limit);
    if (rows.length === 0) {
      break;
    }
    const result = await purgeRevokedMediaBatch(admin, rows, {
      dryRun: options.dryRun,
    });
    batches.push(result);
    totalRemoved += result.removedPaths.length;
    totalCompletedEvents += result.completedCount;
    failures.push(...result.failures);

    if (options.dryRun) {
      break;
    }
    if (result.removedPaths.length === 0 && result.failures.length > 0) {
      break;
    }
  }

  return { batches, totalRemoved, totalCompletedEvents, failures };
}
