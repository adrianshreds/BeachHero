/**
 * Storage API quarantine primitives for HERO-19 retention.
 * Pure helpers that take a service-role Supabase client — used by server actions,
 * ops reconcile, and integration tests. Never edit storage.objects via SQL here.
 *
 * Every Storage operation is a durable, resumable state machine:
 * authorize/record state in DB first → idempotent Storage steps that inspect
 * both possible locations → record completion.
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
  reinstateStatus: "idle" | "restoring";
  quarantineBucket: string | null;
  quarantinePath: string | null;
  previousBucket: string;
  previousPath: string;
};

/** Optional fault injection for integration tests (never used in production paths). */
export type StorageFaultPoint =
  | "after_copy"
  | "after_move"
  | "after_remove"
  | "before_record"
  | "after_restore"
  | "before_complete_reinstate";

export type StorageFaultHook = {
  point: StorageFaultPoint;
  error?: string;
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

function maybeFault(hook: StorageFaultHook | undefined, point: StorageFaultPoint) {
  if (hook?.point === point) {
    throw new Error(hook.error ?? `injected fault at ${point}`);
  }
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

export async function storageObjectSize(
  admin: SupabaseClient,
  bucket: string,
  path: string,
): Promise<number | null> {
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
  const obj = (listed.data ?? []).find((row) => row.name === name);
  if (!obj) {
    return null;
  }
  const meta = obj.metadata as { size?: number } | null | undefined;
  if (typeof meta?.size === "number") {
    return meta.size;
  }
  if (typeof (obj as { size?: number }).size === "number") {
    return (obj as { size?: number }).size ?? null;
  }
  return null;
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

async function copyObjectCrossBucket(
  admin: SupabaseClient,
  sourceBucket: string,
  sourcePath: string,
  destBucket: string,
  destPath: string,
  options: { upsert: boolean },
): Promise<void> {
  const downloaded = await admin.storage.from(sourceBucket).download(sourcePath);
  if (downloaded.error || !downloaded.data) {
    throw new Error(
      `storage cross-bucket download failed: ${downloaded.error?.message ?? "no data"}`,
    );
  }
  const uploaded = await admin.storage.from(destBucket).upload(destPath, downloaded.data, {
    contentType: downloaded.data.type || "application/octet-stream",
    upsert: options.upsert,
  });
  if (uploaded.error) {
    // Treat identical destination as done when upsert was not requested.
    const destPresent = await storageObjectListed(admin, destBucket, destPath);
    if (!destPresent) {
      throw new Error(
        `storage cross-bucket upload failed: ${uploaded.error.message}`,
      );
    }
  }
}

export type MediaStorageOp = "quarantine" | "restore" | "purge";

export async function claimMediaStorageOp(
  admin: SupabaseClient,
  eventId: string,
  op: MediaStorageOp,
  ttlSeconds = 300,
): Promise<string> {
  const claimed = await admin.rpc("claim_media_storage_op", {
    p_event_id: eventId,
    p_op: op,
    p_ttl_seconds: ttlSeconds,
  });
  if (claimed.error) {
    throw new Error(`claim_media_storage_op failed: ${claimed.error.message}`);
  }
  if (typeof claimed.data !== "string" || !claimed.data) {
    throw new Error("claim_media_storage_op returned no lease token");
  }
  return claimed.data;
}

export async function validateMediaStorageLease(
  admin: SupabaseClient,
  eventId: string,
  op: MediaStorageOp,
  leaseToken: string,
): Promise<void> {
  const validated = await admin.rpc("validate_media_storage_lease", {
    p_event_id: eventId,
    p_op: op,
    p_lease_token: leaseToken,
  });
  if (validated.error) {
    throw new Error(
      `validate_media_storage_lease failed: ${validated.error.message}`,
    );
  }
  if (validated.data !== true) {
    throw new Error(`storage ${op} lease invalid or expired`);
  }
}

/** Release a lease after a failed Storage step (best effort). */
export async function releaseMediaStorageOp(
  admin: SupabaseClient,
  eventId: string,
  leaseToken: string,
): Promise<void> {
  const released = await admin.rpc("release_media_storage_op", {
    p_event_id: eventId,
    p_lease_token: leaseToken,
  });
  if (released.error) {
    // The lease still expires on its TTL; don't mask the original failure.
    console.error(
      `release_media_storage_op failed: ${released.error.message}`,
    );
  }
}

async function requireLease(
  admin: SupabaseClient,
  eventId: string,
  op: MediaStorageOp,
  leaseToken: string | undefined,
): Promise<void> {
  if (!leaseToken) {
    return;
  }
  await validateMediaStorageLease(admin, eventId, op, leaseToken);
}

/**
 * Idempotent quarantine: inspect both original and quarantine locations, resume.
 * - original present, quarantine absent → move (same bucket) or copy (cross-bucket)
 * - both present → verify dest size via list metadata, remove original
 * - original absent, quarantine present → record completion
 * - both absent → error (never record completion)
 */
export async function quarantineMediaObject(
  admin: SupabaseClient,
  options: {
    eventId: string;
    sourceBucket: string;
    sourcePath: string;
    quarantineBucket?: string;
    quarantinePath?: string;
    leaseToken?: string;
    fault?: StorageFaultHook;
  },
): Promise<QuarantineLocation> {
  const destBucket = options.quarantineBucket ?? MEDIA_PRIVATE_BUCKET;
  const destPath =
    options.quarantinePath ??
    quarantineObjectPath(options.eventId, options.sourcePath);

  const originalPresent = await storageObjectListed(
    admin,
    options.sourceBucket,
    options.sourcePath,
  );
  const quarantinePresent = await storageObjectListed(
    admin,
    destBucket,
    destPath,
  );

  if (!originalPresent && !quarantinePresent) {
    throw new Error(
      `quarantine both absent: ${options.sourceBucket}/${options.sourcePath} and ${destBucket}/${destPath}`,
    );
  }

  if (!originalPresent && quarantinePresent) {
    await confirmPresent(admin, destBucket, destPath, "quarantine dest");
    return { bucket: destBucket, path: destPath };
  }

  if (originalPresent && !quarantinePresent) {
    await confirmPresent(
      admin,
      options.sourceBucket,
      options.sourcePath,
      "quarantine source",
    );

    if (options.sourceBucket === destBucket) {
      await requireLease(
        admin,
        options.eventId,
        "quarantine",
        options.leaseToken,
      );
      const moved = await admin.storage
        .from(options.sourceBucket)
        .move(options.sourcePath, destPath);
      if (moved.error) {
        throw new Error(`storage move failed: ${moved.error.message}`);
      }
      maybeFault(options.fault, "after_move");
      await confirmPresent(admin, destBucket, destPath, "quarantine dest");
      await confirmAbsent(
        admin,
        options.sourceBucket,
        options.sourcePath,
        "quarantine source after move",
      );
      return { bucket: destBucket, path: destPath };
    }

    await requireLease(
      admin,
      options.eventId,
      "quarantine",
      options.leaseToken,
    );
    await copyObjectCrossBucket(
      admin,
      options.sourceBucket,
      options.sourcePath,
      destBucket,
      destPath,
      { upsert: true },
    );
    maybeFault(options.fault, "after_copy");
    await confirmPresent(admin, destBucket, destPath, "quarantine copy dest");
  }

  // both present (or just finished copy): verify dest then remove original
  if (
    (await storageObjectListed(admin, options.sourceBucket, options.sourcePath)) &&
    (await storageObjectListed(admin, destBucket, destPath))
  ) {
    const destSize = await storageObjectSize(admin, destBucket, destPath);
    if (destSize === null || destSize <= 0) {
      // Fall back to downloadability when list metadata omits size.
      await confirmPresent(admin, destBucket, destPath, "quarantine dest size");
    }
    await requireLease(
      admin,
      options.eventId,
      "quarantine",
      options.leaseToken,
    );
    const removed = await admin.storage
      .from(options.sourceBucket)
      .remove([options.sourcePath]);
    if (removed.error) {
      throw new Error(
        `storage remove of original after quarantine copy failed: ${removed.error.message}`,
      );
    }
    maybeFault(options.fault, "after_remove");
    await confirmAbsent(
      admin,
      options.sourceBucket,
      options.sourcePath,
      "quarantine original remove",
    );
  }

  await confirmPresent(admin, destBucket, destPath, "quarantine dest");
  return { bucket: destBucket, path: destPath };
}

/**
 * Idempotent restore: always prefer quarantine bytes (overwrite original),
 * then remove quarantine only when destination size matches.
 */
export async function restoreQuarantinedMediaObject(
  admin: SupabaseClient,
  options: {
    eventId?: string;
    quarantineBucket: string;
    quarantinePath: string;
    destBucket: string;
    destPath: string;
    leaseToken?: string;
    fault?: StorageFaultHook;
  },
): Promise<void> {
  const quarantinePresent = await storageObjectListed(
    admin,
    options.quarantineBucket,
    options.quarantinePath,
  );
  const destPresent = await storageObjectListed(
    admin,
    options.destBucket,
    options.destPath,
  );

  if (!quarantinePresent && destPresent) {
    await confirmPresent(admin, options.destBucket, options.destPath, "restore dest");
    await confirmAbsent(
      admin,
      options.quarantineBucket,
      options.quarantinePath,
      "restore quarantine cleanup",
    );
    return;
  }

  if (!quarantinePresent && !destPresent) {
    throw new Error(
      `restore both absent: ${options.quarantineBucket}/${options.quarantinePath} and ${options.destBucket}/${options.destPath}`,
    );
  }

  // Quarantine present: copy reviewed bytes onto the original key with overwrite
  // so any planted destination object loses to the quarantine copy.
  await confirmPresent(
    admin,
    options.quarantineBucket,
    options.quarantinePath,
    "restore quarantine source",
  );

  if (
    options.quarantineBucket === options.destBucket &&
    !destPresent
  ) {
    if (options.eventId) {
      await requireLease(admin, options.eventId, "restore", options.leaseToken);
    }
    const moved = await admin.storage
      .from(options.quarantineBucket)
      .move(options.quarantinePath, options.destPath);
    if (moved.error) {
      throw new Error(`storage restore move failed: ${moved.error.message}`);
    }
    maybeFault(options.fault, "after_move");
  } else {
    if (options.eventId) {
      await requireLease(admin, options.eventId, "restore", options.leaseToken);
    }
    await copyObjectCrossBucket(
      admin,
      options.quarantineBucket,
      options.quarantinePath,
      options.destBucket,
      options.destPath,
      { upsert: true },
    );
    maybeFault(options.fault, "after_copy");
    await confirmPresent(
      admin,
      options.destBucket,
      options.destPath,
      "restore dest",
    );
  }

  if (
    (await storageObjectListed(
      admin,
      options.quarantineBucket,
      options.quarantinePath,
    )) &&
    (await storageObjectListed(admin, options.destBucket, options.destPath))
  ) {
    const quarantineSize = await storageObjectSize(
      admin,
      options.quarantineBucket,
      options.quarantinePath,
    );
    const destSize = await storageObjectSize(
      admin,
      options.destBucket,
      options.destPath,
    );
    if (
      quarantineSize !== null &&
      destSize !== null &&
      quarantineSize !== destSize
    ) {
      throw new Error(
        `restore dest size mismatch (quarantine=${quarantineSize} dest=${destSize}); refusing to delete quarantine copy`,
      );
    }
    if (destSize === null || destSize <= 0) {
      await confirmPresent(admin, options.destBucket, options.destPath, "restore dest");
    }
    if (options.eventId) {
      await requireLease(admin, options.eventId, "restore", options.leaseToken);
    }
    const removed = await admin.storage
      .from(options.quarantineBucket)
      .remove([options.quarantinePath]);
    if (removed.error) {
      throw new Error(
        `storage remove of quarantine after restore failed: ${removed.error.message}`,
      );
    }
    maybeFault(options.fault, "after_remove");
  }

  maybeFault(options.fault, "after_restore");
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
  leaseToken: string,
): Promise<void> {
  const recorded = await admin.rpc("record_media_quarantine", {
    p_event_id: eventId,
    p_bucket: location.bucket,
    p_path: location.path,
    p_lease_token: leaseToken,
  });
  if (recorded.error) {
    throw new Error(`record_media_quarantine failed: ${recorded.error.message}`);
  }
  if (recorded.data !== true) {
    throw new Error("record_media_quarantine did not update a pending event");
  }
}

export async function completeMediaReinstatement(
  admin: SupabaseClient,
  eventId: string,
  leaseToken: string,
): Promise<void> {
  const completed = await admin.rpc("complete_media_reinstatement", {
    p_event_id: eventId,
    p_lease_token: leaseToken,
  });
  if (completed.error) {
    throw new Error(
      `complete_media_reinstatement failed: ${completed.error.message}`,
    );
  }
}

export async function loadActiveRetentionEvent(
  admin: SupabaseClient,
  mediaId: string,
): Promise<RetentionEventPaths | null> {
  const loaded = await admin
    .from("media_takedown_events")
    .select(
      "id, media_asset_id, quarantine_status, reinstate_status, quarantine_storage_bucket, quarantine_storage_path, previous_storage_bucket, previous_storage_path",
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
    reinstateStatus: (loaded.data.reinstate_status as "idle" | "restoring") ?? "idle",
    quarantineBucket: loaded.data.quarantine_storage_bucket,
    quarantinePath: loaded.data.quarantine_storage_path,
    previousBucket: loaded.data.previous_storage_bucket,
    previousPath: loaded.data.previous_storage_path,
  };
}

export async function loadRetentionEventById(
  admin: SupabaseClient,
  eventId: string,
): Promise<RetentionEventPaths | null> {
  const loaded = await admin
    .from("media_takedown_events")
    .select(
      "id, media_asset_id, quarantine_status, reinstate_status, quarantine_storage_bucket, quarantine_storage_path, previous_storage_bucket, previous_storage_path",
    )
    .eq("id", eventId)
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
    reinstateStatus: (loaded.data.reinstate_status as "idle" | "restoring") ?? "idle",
    quarantineBucket: loaded.data.quarantine_storage_bucket,
    quarantinePath: loaded.data.quarantine_storage_path,
    previousBucket: loaded.data.previous_storage_bucket,
    previousPath: loaded.data.previous_storage_path,
  };
}

/**
 * Quarantine original bytes for a pending retention event and record completion.
 * Claims a Storage lease before any move/copy/remove. Leaves the event pending
 * on any failure (caller / ops reconcile retries).
 */
export async function completePendingQuarantine(
  admin: SupabaseClient,
  event: {
    eventId: string;
    sourceBucket: string;
    sourcePath: string;
    quarantineBucket?: string | null;
    quarantinePath?: string | null;
  },
  options: { fault?: StorageFaultHook; leaseTtlSeconds?: number } = {},
): Promise<QuarantineLocation> {
  const leaseToken = await claimMediaStorageOp(
    admin,
    event.eventId,
    "quarantine",
    options.leaseTtlSeconds ?? 300,
  );
  try {
    const location = await quarantineMediaObject(admin, {
      eventId: event.eventId,
      sourceBucket: event.sourceBucket,
      sourcePath: event.sourcePath,
      quarantineBucket: event.quarantineBucket ?? undefined,
      quarantinePath: event.quarantinePath ?? undefined,
      leaseToken,
      fault: options.fault,
    });
    maybeFault(options.fault, "before_record");
    await recordMediaQuarantine(admin, event.eventId, location, leaseToken);
    return location;
  } catch (err) {
    await releaseMediaStorageOp(admin, event.eventId, leaseToken);
    throw err;
  }
}

/**
 * After begin_media_reinstatement: claim restore lease → idempotent Storage
 * restore (always both-location / overwrite) → complete RPC.
 * On failure the event stays restoring for ops reconcile.
 */
export async function completeRestoringReinstatement(
  admin: SupabaseClient,
  event: RetentionEventPaths,
  options: { fault?: StorageFaultHook; leaseTtlSeconds?: number } = {},
): Promise<void> {
  if (event.quarantineStatus !== "done") {
    throw new Error(
      "quarantine must complete before reinstatement; reconcile quarantine first",
    );
  }
  if (!event.quarantineBucket || !event.quarantinePath) {
    throw new Error("quarantine location missing");
  }

  const leaseToken = await claimMediaStorageOp(
    admin,
    event.eventId,
    "restore",
    options.leaseTtlSeconds ?? 300,
  );

  try {
    await restoreQuarantinedMediaObject(admin, {
      eventId: event.eventId,
      quarantineBucket: event.quarantineBucket,
      quarantinePath: event.quarantinePath,
      destBucket: event.previousBucket,
      destPath: event.previousPath,
      leaseToken,
      fault: options.fault,
    });

    maybeFault(options.fault, "before_complete_reinstate");
    await completeMediaReinstatement(admin, event.eventId, leaseToken);
  } catch (err) {
    await releaseMediaStorageOp(admin, event.eventId, leaseToken);
    throw err;
  }
}

export type PendingQuarantineRow = {
  event_id: string;
  media_asset_id: string;
  event_type: string;
  storage_bucket: string;
  storage_path: string;
  quarantine_bucket: string;
  quarantine_path: string;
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

export type PendingReinstatementRow = {
  event_id: string;
  media_asset_id: string;
  quarantine_status: "pending" | "done";
  previous_storage_bucket: string;
  previous_storage_path: string;
  quarantine_storage_bucket: string | null;
  quarantine_storage_path: string | null;
  reinstate_started_at: string | null;
};

export async function listPendingMediaReinstatements(
  admin: SupabaseClient,
  limit = 100,
): Promise<PendingReinstatementRow[]> {
  const listed = await admin.rpc("list_pending_media_reinstatements", {
    p_limit: limit,
  });
  if (listed.error) {
    throw new Error(
      `list_pending_media_reinstatements failed: ${listed.error.message}`,
    );
  }
  return (listed.data ?? []) as PendingReinstatementRow[];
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
        quarantineBucket: row.quarantine_bucket,
        quarantinePath: row.quarantine_path,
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

export async function abandonStaleMediaReinstatement(
  admin: SupabaseClient,
  eventId: string,
): Promise<boolean> {
  const abandoned = await admin.rpc("abandon_stale_media_reinstatement", {
    p_event_id: eventId,
  });
  if (abandoned.error) {
    throw new Error(
      `abandon_stale_media_reinstatement failed: ${abandoned.error.message}`,
    );
  }
  return abandoned.data === true;
}

export async function reconcilePendingReinstatements(
  admin: SupabaseClient,
  options: { limit?: number; dryRun?: boolean } = {},
): Promise<{
  listed: PendingReinstatementRow[];
  completed: string[];
  abandoned: string[];
  failures: QuarantineReconcileFailure[];
}> {
  const listed = await listPendingMediaReinstatements(
    admin,
    options.limit ?? 100,
  );
  const completed: string[] = [];
  const abandoned: string[] = [];
  const failures: QuarantineReconcileFailure[] = [];

  for (const row of listed) {
    if (options.dryRun) {
      continue;
    }
    try {
      // Finish the authorized reinstatement first; only a restore that keeps
      // failing past the stale window is abandoned.
      await completeRestoringReinstatement(admin, {
        eventId: row.event_id,
        mediaAssetId: row.media_asset_id,
        sourceBucket: row.previous_storage_bucket,
        sourcePath: row.previous_storage_path,
        quarantineStatus: row.quarantine_status,
        reinstateStatus: "restoring",
        quarantineBucket: row.quarantine_storage_bucket,
        quarantinePath: row.quarantine_storage_path,
        previousBucket: row.previous_storage_bucket,
        previousPath: row.previous_storage_path,
      });
      completed.push(row.event_id);
    } catch (err) {
      try {
        if (await abandonStaleMediaReinstatement(admin, row.event_id)) {
          abandoned.push(row.event_id);
          continue;
        }
      } catch (abandonErr) {
        failures.push({
          event_id: row.event_id,
          storage_bucket: row.previous_storage_bucket,
          storage_path: row.previous_storage_path,
          error:
            abandonErr instanceof Error
              ? abandonErr.message
              : "abandon stale reinstatement failed",
        });
        continue;
      }
      failures.push({
        event_id: row.event_id,
        storage_bucket: row.previous_storage_bucket,
        storage_path: row.previous_storage_path,
        error:
          err instanceof Error ? err.message : "unknown reinstatement failure",
      });
    }
  }

  return { listed, completed, abandoned, failures };
}

export type LegacyRevokedRow = {
  cleanup_id: string | null;
  bucket_id: string;
  revoked_name: string;
  original_name: string;
  media_asset_id: string | null;
  takedown_event_id: string | null;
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
  cleanup_id: string | null;
  bucket_id: string;
  revoked_name: string;
  original_name: string;
  error: string;
};

/**
 * Process durable legacy_revoked_object_cleanups rows: realign metadata (if
 * still named revoked) → Storage API delete of original_name → confirm absence
 * → mark done. Failures keep the row pending with last_error.
 */
export async function reconcileLegacyRevokedMetadata(
  admin: SupabaseClient,
  options: {
    limit?: number;
    dryRun?: boolean;
    fault?: StorageFaultHook;
  } = {},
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
    if (!row.cleanup_id) {
      failures.push({
        cleanup_id: null,
        bucket_id: row.bucket_id,
        revoked_name: row.revoked_name,
        original_name: row.original_name,
        error: "cleanup row missing",
      });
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
        // Already gone: realign found nothing and both names are absent.
        const revokedGone = !(await storageObjectListed(
          admin,
          row.bucket_id,
          row.revoked_name,
        ));
        const originalGone = !(await storageObjectListed(
          admin,
          row.bucket_id,
          row.original_name,
        ));
        if (revokedGone && originalGone) {
          await confirmAbsent(
            admin,
            row.bucket_id,
            row.original_name,
            "legacy already gone",
          );
          await confirmAbsent(
            admin,
            row.bucket_id,
            row.revoked_name,
            "legacy revoked already gone",
          );
          const completedGone = await admin.rpc(
            "complete_legacy_revoked_object_cleanup",
            { p_cleanup_id: row.cleanup_id },
          );
          if (completedGone.error) {
            throw new Error(completedGone.error.message);
          }
          purged.push(row.original_name);
          continue;
        }
        throw new Error("realign returned false (row missing?)");
      }

      maybeFault(options.fault, "after_move");

      const removed = await admin.storage
        .from(row.bucket_id)
        .remove([row.original_name]);
      if (removed.error) {
        throw new Error(`storage remove failed: ${removed.error.message}`);
      }

      maybeFault(options.fault, "after_remove");

      await confirmAbsent(
        admin,
        row.bucket_id,
        row.original_name,
        "legacy reconcile purge",
      );

      const completed = await admin.rpc(
        "complete_legacy_revoked_object_cleanup",
        { p_cleanup_id: row.cleanup_id },
      );
      if (completed.error) {
        throw new Error(completed.error.message);
      }
      purged.push(row.original_name);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "unknown legacy failure";
      await admin.rpc("mark_legacy_revoked_object_cleanup_failure", {
        p_cleanup_id: row.cleanup_id,
        p_error: message,
      });
      failures.push({
        cleanup_id: row.cleanup_id,
        bucket_id: row.bucket_id,
        revoked_name: row.revoked_name,
        original_name: row.original_name,
        error: message,
      });
    }
  }

  return { listed, purged, skipped, failures };
}
