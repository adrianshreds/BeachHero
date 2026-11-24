import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * TES-3: after a moderator hide, the private original moves out of the owner's
 * folder to `hidden/<media id>/<file>` in the same private bucket.
 *
 * Why: Storage signed URLs are bound to the object path. Moving the object makes
 * any URL issued before the hide (full or Range request) stop serving at once,
 * while the bytes stay private and intact. No owner, visitor or surfer policy
 * covers `hidden/`: only moderators (bucket-wide read) and server code can reach
 * it, and migration 20261124110000 keeps the vacated owner path closed so the
 * owner cannot upload bytes back to where an old link points.
 *
 * The media row keeps its original `storage_path` as the upload record; the
 * hidden location is derived from it. Idempotent and safe to retry after a
 * partial failure: Storage's move copies first and switches the object record
 * in one database transaction, so the object is at exactly one of the two
 * paths, never lost. Anything ambiguous is reported as not secured and changes
 * nothing.
 *
 * Failure reasons are honest about what is known: `storage_error` means the
 * original was confirmed still at the owner path (so earlier links still
 * work); `unconfirmed` means Storage could not say where the file is (for
 * example both checks answered 503), so it may or may not be secured.
 */
export const HIDDEN_MEDIA_PREFIX = "hidden";

export function hiddenMediaPath(mediaId: string, storagePath: string): string {
  const file = storagePath.split("/").filter(Boolean).pop() || "original";
  return `${HIDDEN_MEDIA_PREFIX}/${mediaId}/${file}`;
}

export type SecureHiddenMediaResult =
  | { ok: true; moved: boolean }
  | { ok: false; reason: "not_found" | "not_hidden" | "storage_error" | "unconfirmed" };

export type HiddenMediaStorageState = "secured" | "pending" | "unknown";

type Admin = ReturnType<typeof createAdminClient>;
type Bucket = ReturnType<Admin["storage"]["from"]>;
type HiddenRow = { id: string; storage_bucket: string; storage_path: string };

async function objectExists(bucket: Bucket, path: string): Promise<boolean | null> {
  try {
    const { data, error } = await bucket.exists(path);
    // supabase-js answers a missing object (HTTP 400/404) with data false.
    if (data === false) return false;
    if (error) return null;
    return data === true;
  } catch {
    return null;
  }
}

async function loadHiddenRow(admin: Admin, mediaId: string):
  Promise<{ row: HiddenRow } | { reason: "not_found" | "not_hidden" | "unconfirmed" }> {
  const { data: row, error } = await admin
    .from("media_assets")
    .select("id, storage_bucket, storage_path, moderation_status")
    .eq("id", mediaId)
    .maybeSingle();
  if (error) return { reason: "unconfirmed" };
  if (!row) return { reason: "not_found" };
  if (row.moderation_status !== "removed") return { reason: "not_hidden" };
  if (typeof row.storage_path !== "string" || !row.storage_path) return { reason: "unconfirmed" };
  return { row: row as HiddenRow };
}

async function locate(bucket: Bucket, row: HiddenRow) {
  const destination = hiddenMediaPath(row.id, row.storage_path);
  const [atOriginal, atHidden] = await Promise.all([
    objectExists(bucket, row.storage_path),
    objectExists(bucket, destination),
  ]);
  return { destination, atOriginal, atHidden };
}

/** Only for media already hidden by a moderator (moderation_status = removed). */
export async function secureHiddenMediaStorage(mediaId: string): Promise<SecureHiddenMediaResult> {
  try {
    const admin = createAdminClient();
    const loaded = await loadHiddenRow(admin, mediaId);
    if ("reason" in loaded) return { ok: false, reason: loaded.reason };
    const { row } = loaded;

    // Legacy public-bucket objects are renamed by the HERO-15 takedown trigger
    // in the same transaction as the hide, which already breaks path-bound URLs.
    if (row.storage_bucket === "media-public") return { ok: true, moved: false };
    if (row.storage_bucket !== "media-private") return { ok: false, reason: "unconfirmed" };

    const bucket = admin.storage.from("media-private");
    const where = await locate(bucket, row);
    // Already secured by an earlier attempt (or its reply was lost).
    if (where.atOriginal === false && where.atHidden === true) return { ok: true, moved: false };
    // Only move a present original into an empty hidden slot. Never overwrite.
    if (where.atOriginal !== true || where.atHidden !== false) return notMoved(where);

    const moved = await bucket.move(row.storage_path, where.destination);
    if (!moved.error) return { ok: true, moved: true };

    // The move may have committed even though its reply failed.
    const after = await locate(bucket, row);
    if (after.atOriginal === false && after.atHidden === true) return { ok: true, moved: true };
    return notMoved(after);
  } catch {
    return { ok: false, reason: "unconfirmed" };
  }
}

/** Not secured for certain only when the original was seen at the owner path. */
function notMoved(where: { atOriginal: boolean | null }): SecureHiddenMediaResult {
  return { ok: false, reason: where.atOriginal === true ? "storage_error" : "unconfirmed" };
}

/** For the moderator page: whether a hidden item's original has left the owner path. */
export async function hiddenMediaStorageState(mediaId: string): Promise<HiddenMediaStorageState> {
  try {
    const admin = createAdminClient();
    const loaded = await loadHiddenRow(admin, mediaId);
    if ("reason" in loaded) return "unknown";
    if (loaded.row.storage_bucket === "media-public") return "secured";
    if (loaded.row.storage_bucket !== "media-private") return "unknown";
    const where = await locate(admin.storage.from("media-private"), loaded.row);
    if (where.atOriginal === false && where.atHidden === true) return "secured";
    if (where.atOriginal === true) return "pending";
    return "unknown";
  } catch {
    return "unknown";
  }
}
