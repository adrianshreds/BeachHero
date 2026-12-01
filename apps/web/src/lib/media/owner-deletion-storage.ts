import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { HIDDEN_MEDIA_PREFIX } from "@/lib/media/hidden-media-storage";
import { assertOwnedStoragePath } from "@/lib/media/upload-rules";

/**
 * TES-3: an owner's deletion (one hidden upload, or the whole account) also
 * removes the hidden original that a moderator hide moved to
 * `hidden/<media id>/` in media-private.
 *
 * Objects are removed through the Storage API (SQL deletes leave the bytes and
 * are blocked by Storage). Every removal is then confirmed by listing again:
 * only a successful, empty listing counts as removed. Any Storage error means
 * "not confirmed", and the caller must then keep the database record it can
 * retry from (the media row, or the account's cleanup record).
 *
 * The owner location is always cleared and confirmed BEFORE the hidden one. A
 * hide that is still securing the file moves it in that direction only, so a
 * file that is gone from the owner path and then absent from `hidden/` is gone.
 */
type Admin = ReturnType<typeof createAdminClient>;
type Bucket = ReturnType<Admin["storage"]["from"]>;

const PAGE = 100;
const MAX_PASSES = 3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Every bucket where an account can store files in its own folder. */
const OWNER_BUCKETS = ["media-private", "media-public", "avatars"] as const;

/** Every object below a folder. Throws when Storage cannot answer. */
async function listTree(bucket: Bucket, folder: string): Promise<string[]> {
  const found: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(folder, {
      limit: PAGE,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (error || !data) throw error ?? new Error("storage listing unavailable");
    for (const entry of data) {
      const path = `${folder}/${entry.name}`;
      // Folders are listed without an object id.
      if (entry.id === null) found.push(...(await listTree(bucket, path)));
      else found.push(path);
    }
    if (data.length < PAGE) return found;
  }
}

/** One upload's own objects: its file, plus HERO-15 `.revoked-<uuid>` renames of it. */
async function listUpload(bucket: Bucket, storagePath: string): Promise<string[]> {
  const cut = storagePath.lastIndexOf("/");
  const folder = storagePath.slice(0, cut);
  const file = storagePath.slice(cut + 1);
  const found: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(folder, {
      limit: PAGE,
      offset,
      search: file,
      sortBy: { column: "name", order: "asc" },
    });
    if (error || !data) throw error ?? new Error("storage listing unavailable");
    for (const e of data) {
      if (e.id !== null && (e.name === file || e.name.startsWith(`${file}.revoked-`))) found.push(`${folder}/${e.name}`);
    }
    if (data.length < PAGE) return found;
  }
}

/** Remove everything `list` finds until a fresh listing is empty. */
async function clear(bucket: Bucket, list: () => Promise<string[]>): Promise<boolean> {
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const paths = await list();
    if (paths.length === 0) return true;
    for (let i = 0; i < paths.length; i += PAGE) {
      const { error } = await bucket.remove(paths.slice(i, i + PAGE));
      if (error) throw error;
    }
  }
  return (await list()).length === 0;
}

/** True only when the upload's file is confirmed gone from both locations. */
export async function removeUploadStorage(row: {
  id: string;
  photographer_id: string;
  storage_bucket: string;
  storage_path: string;
}): Promise<boolean> {
  try {
    // The service role bypasses RLS, so never act outside the owner's folder.
    if (!UUID_RE.test(row.id) || !UUID_RE.test(row.photographer_id)) return false;
    if (!assertOwnedStoragePath(row.photographer_id, row.storage_path)) return false;
    if (row.storage_path.split("/").some((part) => !part || part === "." || part === "..")) return false;
    if (row.storage_bucket !== "media-private" && row.storage_bucket !== "media-public") return false;

    const { storage } = createAdminClient();
    const owned = storage.from(row.storage_bucket);
    if (!(await clear(owned, () => listUpload(owned, row.storage_path)))) return false;
    const hidden = storage.from("media-private");
    return await clear(hidden, () => listTree(hidden, `${HIDDEN_MEDIA_PREFIX}/${row.id}`));
  } catch {
    return false;
  }
}

/** Every media id of the account, or null when they could not all be read. */
export async function ownedMediaIds(userId: string): Promise<string[] | null> {
  try {
    const admin = createAdminClient();
    const ids: string[] = [];
    for (;;) {
      let query = admin.from("media_assets").select("id").eq("photographer_id", userId);
      if (ids.length > 0) query = query.gt("id", ids[ids.length - 1]!);
      const { data, error } = await query.order("id", { ascending: true }).limit(PAGE);
      if (error || !data) return null;
      ids.push(...data.map((r) => r.id as string));
      if (data.length < PAGE) return ids;
    }
  } catch {
    return null;
  }
}

/** Where migration 20261130110000 records what a deleted account still has stored. */
const CLEANUPS = "account_storage_cleanups";
/**
 * An upload that started before the deletion can still land after it. The
 * record stays open this long past the deletion, then one more confirmed sweep
 * closes it.
 */
const LATE_UPLOAD_WINDOW_MS = 24 * 60 * 60 * 1000;

/** False unless the durable cleanup record can be read: never delete without it. */
export async function accountCleanupAvailable(): Promise<boolean> {
  try {
    const { error } = await createAdminClient().from(CLEANUPS).select("user_id").limit(1);
    return !error;
  } catch {
    return false;
  }
}

/**
 * gone: Auth itself says this user does not exist. exists: Auth returned it.
 * Any other 404 or error proves nothing.
 */
export async function accountState(userId: string): Promise<"gone" | "exists" | "unknown"> {
  try {
    const { data, error } = await createAdminClient().auth.admin.getUserById(userId);
    if (error) return error.status === 404 && error.code === "user_not_found" ? "gone" : "unknown";
    return data?.user?.id === userId ? "exists" : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * finished: Storage confirmed everything is gone and the record was moved on.
 * open: not confirmed, and the record was read, so a retry will find it.
 * unrecorded: the record is missing or could not be read.
 */
export type AccountCleanupOutcome = "finished" | "open" | "unrecorded";

/**
 * Finish a deleted account's Storage cleanup from the record its deletion
 * wrote, which holds every media id the account had at that moment, however
 * late it was created or hidden. Scoped to that account's own folders and ids,
 * and idempotent: safe to repeat after any partial failure.
 */
export async function finishAccountCleanup(userId: string): Promise<AccountCleanupOutcome> {
  let outcome: AccountCleanupOutcome = "unrecorded";
  try {
    const admin = createAdminClient();
    const { data: row, error } = await admin
      .from(CLEANUPS)
      .select("user_id, media_ids, deleted_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error || !row) return outcome;
    outcome = "open";

    const startedAt = Date.now();
    const windowEnds = Date.parse(row.deleted_at) + LATE_UPLOAD_WINDOW_MS;
    if (!Array.isArray(row.media_ids) || Number.isNaN(windowEnds)) return outcome;
    // Never sweep the folders of an account that still exists.
    if ((await accountState(userId)) !== "gone") return outcome;
    if (!(await removeAccountStorage(userId, row.media_ids as string[]))) return outcome;

    // A record that could not be moved on stays due, so it is not finished.
    const written =
      startedAt >= windowEnds
        ? await admin.from(CLEANUPS).delete().eq("user_id", userId)
        : await admin.from(CLEANUPS).update({ check_after: new Date(windowEnds).toISOString() }).eq("user_id", userId);
    return written.error ? outcome : "finished";
  } catch {
    return outcome;
  }
}

/**
 * Best effort for a deleted account whose record is missing or unreadable, from
 * the ids read before the deletion. Never reported as finished.
 */
export async function sweepUnrecordedAccount(userId: string, mediaIds: readonly string[]): Promise<void> {
  if ((await accountState(userId)) === "gone") await removeAccountStorage(userId, mediaIds);
}

/**
 * Every deleted account whose cleanup is due now, or null when they could not
 * all be read. Pages by id, so no record depends on updating another to be seen.
 */
export async function dueAccountCleanups(): Promise<string[] | null> {
  try {
    const admin = createAdminClient();
    const now = new Date().toISOString();
    const ids: string[] = [];
    for (;;) {
      let query = admin.from(CLEANUPS).select("user_id").lte("check_after", now);
      if (ids.length > 0) query = query.gt("user_id", ids[ids.length - 1]!);
      const { data, error } = await query.order("user_id", { ascending: true }).limit(PAGE);
      if (error || !data) return null;
      if (data.length === 0) return ids;
      ids.push(...data.map((r) => r.user_id as string));
    }
  } catch {
    return null;
  }
}

/**
 * For accounts that are gone. True only when the account's folders and its
 * hidden originals are confirmed empty. A location that fails does not hold
 * back the others; the order (owner folders first) is kept.
 */
async function removeAccountStorage(userId: string, mediaIds: readonly string[]): Promise<boolean> {
  if (!UUID_RE.test(userId) || !mediaIds.every((id) => UUID_RE.test(id))) return false;
  const admin = createAdminClient();
  let confirmed = true;
  const attempt = async (bucket: Bucket, folder: string) => {
    try {
      if (!(await clear(bucket, () => listTree(bucket, folder)))) confirmed = false;
    } catch {
      confirmed = false;
    }
  };
  for (const name of OWNER_BUCKETS) await attempt(admin.storage.from(name), userId);

  const hidden = admin.storage.from("media-private");
  for (let i = 0; i < mediaIds.length; i += PAGE) {
    const ids = mediaIds.slice(i, i + PAGE);
    // The deleted account's records are gone, so a record with one of these ids
    // is someone else's new upload: its hidden folder is not ours to clear.
    const taken = await liveMediaIds(admin, ids);
    for (const id of ids) {
      if (!taken || taken.has(id)) confirmed = false;
      else await attempt(hidden, `${HIDDEN_MEDIA_PREFIX}/${id}`);
    }
  }
  return confirmed;
}

/** Which of these ids have a media record now, or null when that cannot be read. */
async function liveMediaIds(admin: Admin, ids: readonly string[]): Promise<Set<string> | null> {
  try {
    const { data, error } = await admin.from("media_assets").select("id").in("id", [...ids]);
    return error || !data ? null : new Set(data.map((r) => r.id as string));
  } catch {
    return null;
  }
}
