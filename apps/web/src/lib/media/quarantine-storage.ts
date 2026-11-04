/**
 * Storage API quarantine primitives for HERO-19 retention.
 * Pure helpers that take a service-role Supabase client — used by server actions,
 * ops reconcile, and integration tests. Never edit storage.objects via SQL here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const MEDIA_PRIVATE_BUCKET = "media-private";
export const MEDIA_PUBLIC_BUCKET = "media-public";

export type QuarantineLocation = {
  bucket: string;
  path: string;
};

export type RetentionEventPaths = {
  eventId: string;
  mediaAssetId: string;
  sourceBucket: string;
  sourcePath: string;
  quarantineStatus: "pending" | "done";
  quarantineBucket: string | null;
  quarantinePath: string | null;
  previousBucket: string;
  previousPath: string;
};

function splitObjectPath(path: string): { parent: string; name: string } {
  const idx = path.lastIndexOf("/");
  if (idx < 0) {
    return { parent: "", name: path };
  }
  return { parent: path.slice(0, idx), name: path.slice(idx + 1) };
}

export function quarantineObjectPath(
  eventId: string,
  originalPath: string,
): string {
  const { name } = splitObjectPath(originalPath);
  return `quarantine/${eventId}/${name}`;
}

export async function storageObjectListed(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<boolean> {
  const { parent, name } = splitObjectPath(path);
  const listed = await admin.storage.from(bucket).list(parent, {
    search: name,
    limit: 100,
  });
  if (listed.error) {
    throw new Error(
      `storage list failed for ${bucket}/${path}: ${listed.error.message}`,
    );
  }
  return (listed.data ?? []).some((obj) => obj.name === name);
}

export async function storageObjectDownloadFails(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<boolean> {
  const downloaded = await admin.storage.from(bucket).download(path);
  return Boolean(downloaded.error) || !downloaded.data;
}

async function confirmPresent(
  admin: SupabaseClient,
  bucket: string,
  path: string,
  label: string,
): Promise<void> {
  const listed = await storageObjectListed(admin, bucket, path);
  if (!listed) {
    throw new Error(`${label}: object not listed at ${bucket}/${path}`);
  }
  const missing = await storageObjectDownloadFails(admin, bucket, path);
  if (missing) {
    throw new Error(`${label}: object download failed at ${bucket}/${path}`);
  }
}

async function confirmAbsent(
  admin: SupabaseClient,
  bucket: string,
  path: string,
  label: string,
): Promise<void> {
  const listed = await storageObjectListed(admin, bucket, path);
  if (listed) {
    throw new Error(`${label}: object still listed at ${bucket}/${path}`);
  }
  const gone = await storageObjectDownloadFails(admin, bucket, path);
  if (!gone) {
    throw new Error(`${label}: object still downloadable at ${bucket}/${path}`);
  }
}

/**
 * Move bytes into media-private quarantine/<event_id>/<basename>.
 * Same-bucket: Storage API move. Cross-bucket (media-public): copy + remove.
 */
export async function quarantineMediaObject(
  admin: SupabaseClient,
  options: {
    eventId: string;
    sourceBucket: string;
    sourcePath: string;
  },
): Promise<QuarantineLocation> {
  const destBucket = MEDIA_PRIVATE_BUCKET;
  const destPath = quarantineObjectPath(options.eventId, options.sourcePath);

  await confirmPresent(
    admin,
    options.sourceBucket,
    options.sourcePath,
    "quarantine source",
  );

  if (options.sourceBucket === destBucket) {
    const moved = await admin.storage
      .from(options.sourceBucket)
      .move(options.sourcePath, destPath);
    if (moved.error) {
      throw new Error(`storage move failed: ${moved.error.message}`);
    }
  } else {
    // Cross-bucket: copy via download + upload, then remove original (confirm each step).
    const downloaded = await admin.storage
      .from(options.sourceBucket)
      .download(options.sourcePath);
    if (downloaded.error || !downloaded.data) {
      throw new Error(
        `storage cross-bucket download failed: ${downloaded.error?.message ?? "no data"}`,
      );
    }
    const uploaded = await admin.storage
      .from(destBucket)
      .upload(destPath, downloaded.data, {
        contentType: downloaded.data.type || "application/octet-stream",
        upsert: false,
      });
    if (uploaded.error) {
      throw new Error(
        `storage cross-bucket upload failed: ${uploaded.error.message}`,
      );
    }

    await confirmPresent(admin, destBucket, destPath, "quarantine copy dest");

    const removed = await admin.storage
      .from(options.sourceBucket)
      .remove([options.sourcePath]);
    if (removed.error) {
      throw new Error(
        `storage remove of original after quarantine copy failed: ${removed.error.message}`,
      );
    }
    await confirmAbsent(
      admin,
      options.sourceBucket,
      options.sourcePath,
      "quarantine original remove",
    );
  }

  await confirmPresent(admin, destBucket, destPath, "quarantine dest");
  if (options.sourceBucket === destBucket) {
    await confirmAbsent(
      admin,
      options.sourceBucket,
      options.sourcePath,
      "quarantine source after move",
    );
  }

  return { bucket: destBucket, path: destPath };
}

/**
 * Move quarantined bytes back to the original bucket/path before reinstate.
 */
export async function restoreQuarantinedMediaObject(
  admin: SupabaseClient,
  options: {
    quarantineBucket: string;
    quarantinePath: string;
    destBucket: string;
    destPath: string;
  },
): Promise<void> {
  await confirmPresent(
    admin,
    options.quarantineBucket,
    options.quarantinePath,
    "restore quarantine source",
  );

  if (options.quarantineBucket === options.destBucket) {
    const moved = await admin.storage
      .from(options.quarantineBucket)
      .move(options.quarantinePath, options.destPath);
    if (moved.error) {
      throw new Error(`storage restore move failed: ${moved.error.message}`);
    }
  } else {
    const downloaded = await admin.storage
      .from(options.quarantineBucket)
      .download(options.quarantinePath);
    if (downloaded.error || !downloaded.data) {
      throw new Error(
        `storage restore download failed: ${downloaded.error?.message ?? "no data"}`,
      );
    }
    const uploaded = await admin.storage
      .from(options.destBucket)
      .upload(options.destPath, downloaded.data, {
        contentType: downloaded.data.type || "application/octet-stream",
        upsert: false,
      });
    if (uploaded.error) {
      throw new Error(
        `storage restore upload failed: ${uploaded.error.message}`,
      );
    }

    await confirmPresent(
      admin,
      options.destBucket,
      options.destPath,
      "restore dest",
    );

    const removed = await admin.storage
      .from(options.quarantineBucket)
      .remove([options.quarantinePath]);
    if (removed.error) {
      throw new Error(
        `storage remove of quarantine after restore failed: ${removed.error.message}`,
      );
    }
  }

  await confirmPresent(admin, options.destBucket, options.destPath, "restore dest");
  await confirmAbsent(
    admin,
    options.quarantineBucket,
    options.quarantinePath,
    "restore quarantine cleanup",
  );
}

export async function recordMediaQuarantine(
  admin: SupabaseClient,
  eventId: string,
  location: QuarantineLocation,
): Promise<void> {
  const recorded = await admin.rpc("record_media_quarantine", {
    p_event_id: eventId,
    p_bucket: location.bucket,
    p_path: location.path,
  });
  if (recorded.error) {
    throw new Error(`record_media_quarantine failed: ${recorded.error.message}`);
  }
  if (recorded.data !== true) {
    throw new Error("record_media_quarantine did not update a pending event");
  }
}

export async function loadActiveRetentionEvent(
  admin: SupabaseClient,
  mediaId: string,
): Promise<RetentionEventPaths | null> {
  const loaded = await admin
    .from("media_takedown_events")
    .select(
      "id, media_asset_id, quarantine_status, quarantine_storage_bucket, quarantine_storage_path, previous_storage_bucket, previous_storage_path",
    )
    .eq("media_asset_id", mediaId)
    .is("reinstated_at", null)
    .is("purged_at", null)
    .order("taken_down_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (loaded.error) {
    throw new Error(`load retention event failed: ${loaded.error.message}`);
  }
  if (!loaded.data?.previous_storage_path || !loaded.data.previous_storage_bucket) {
    return null;
  }
  return {
    eventId: loaded.data.id,
    mediaAssetId: loaded.data.media_asset_id,
    sourceBucket: loaded.data.previous_storage_bucket,
    sourcePath: loaded.data.previous_storage_path,
    quarantineStatus: loaded.data.quarantine_status as "pending" | "done",
    quarantineBucket: loaded.data.quarantine_storage_bucket,
    quarantinePath: loaded.data.quarantine_storage_path,
    previousBucket: loaded.data.previous_storage_bucket,
    previousPath: loaded.data.previous_storage_path,
  };
}

/**
 * Quarantine original bytes for a pending retention event and record completion.
 * Leaves the event pending on any failure (caller / ops reconcile retries).
 */
export async function completePendingQuarantine(
  admin: SupabaseClient,
  event: {
    eventId: string;
    sourceBucket: string;
    sourcePath: string;
  },
): Promise<QuarantineLocation> {
  const location = await quarantineMediaObject(admin, {
    eventId: event.eventId,
    sourceBucket: event.sourceBucket,
    sourcePath: event.sourcePath,
  });
  await recordMediaQuarantine(admin, event.eventId, location);
  return location;
}

export type PendingQuarantineRow = {
  event_id: string;
  media_asset_id: string;
  event_type: string;
  storage_bucket: string;
  storage_path: string;
  taken_down_at: string;
};

export async function listPendingMediaQuarantine(
  admin: SupabaseClient,
  limit = 100,
): Promise<PendingQuarantineRow[]> {
  const listed = await admin.rpc("list_pending_media_quarantine", {
    p_limit: limit,
  });
  if (listed.error) {
    throw new Error(
      `list_pending_media_quarantine failed: ${listed.error.message}`,
    );
  }
  return (listed.data ?? []) as PendingQuarantineRow[];
}

export type QuarantineReconcileFailure = {
  event_id: string;
  storage_bucket: string;
  storage_path: string;
  error: string;
};

export async function reconcilePendingQuarantines(
  admin: SupabaseClient,
  options: { limit?: number; dryRun?: boolean } = {},
): Promise<{
  listed: PendingQuarantineRow[];
  completed: string[];
  failures: QuarantineReconcileFailure[];
}> {
  const listed = await listPendingMediaQuarantine(admin, options.limit ?? 100);
  const completed: string[] = [];
  const failures: QuarantineReconcileFailure[] = [];

  for (const row of listed) {
    if (options.dryRun) {
      continue;
    }
    try {
      await completePendingQuarantine(admin, {
        eventId: row.event_id,
        sourceBucket: row.storage_bucket,
        sourcePath: row.storage_path,
      });
      completed.push(row.event_id);
    } catch (err) {
      failures.push({
        event_id: row.event_id,
        storage_bucket: row.storage_bucket,
        storage_path: row.storage_path,
        error: err instanceof Error ? err.message : "unknown quarantine failure",
      });
    }
  }

  return { listed, completed, failures };
}

export type LegacyRevokedRow = {
  bucket_id: string;
  revoked_name: string;
  original_name: string;
  object_created_at: string;
  skip_reason: string | null;
};

export async function listLegacyRevokedMetadata(
  admin: SupabaseClient,
  limit = 100,
): Promise<LegacyRevokedRow[]> {
  const listed = await admin.rpc("list_legacy_revoked_metadata_for_reconcile", {
    p_limit: limit,
  });
  if (listed.error) {
    throw new Error(
      `list_legacy_revoked_metadata_for_reconcile failed: ${listed.error.message}`,
    );
  }
  return (listed.data ?? []) as LegacyRevokedRow[];
}

export type LegacyReconcileFailure = {
  bucket_id: string;
  revoked_name: string;
  original_name: string;
  error: string;
};

/**
 * Realign legacy `.revoked-*` metadata to the original key, then Storage API
 * delete + confirm. Skips rows with skip_reason. Retry-safe.
 */
export async function reconcileLegacyRevokedMetadata(
  admin: SupabaseClient,
  options: { limit?: number; dryRun?: boolean } = {},
): Promise<{
  listed: LegacyRevokedRow[];
  purged: string[];
  skipped: LegacyRevokedRow[];
  failures: LegacyReconcileFailure[];
}> {
  const listed = await listLegacyRevokedMetadata(admin, options.limit ?? 100);
  const purged: string[] = [];
  const skipped: LegacyRevokedRow[] = [];
  const failures: LegacyReconcileFailure[] = [];

  for (const row of listed) {
    if (row.skip_reason) {
      skipped.push(row);
      continue;
    }
    if (options.dryRun) {
      continue;
    }

    try {
      const realigned = await admin.rpc(
        "realign_legacy_revoked_storage_metadata",
        {
          p_bucket: row.bucket_id,
          p_revoked_name: row.revoked_name,
          p_original_name: row.original_name,
        },
      );
      if (realigned.error) {
        throw new Error(realigned.error.message);
      }
      if (realigned.data !== true) {
        throw new Error("realign returned false (row missing?)");
      }

      const removed = await admin.storage
        .from(row.bucket_id)
        .remove([row.original_name]);
      if (removed.error) {
        throw new Error(`storage remove failed: ${removed.error.message}`);
      }

      await confirmAbsent(
        admin,
        row.bucket_id,
        row.original_name,
        "legacy reconcile purge",
      );
      purged.push(row.original_name);
    } catch (err) {
      failures.push({
        bucket_id: row.bucket_id,
        revoked_name: row.revoked_name,
        original_name: row.original_name,
        error: err instanceof Error ? err.message : "unknown legacy failure",
      });
    }
  }

  return { listed, purged, skipped, failures };
}
