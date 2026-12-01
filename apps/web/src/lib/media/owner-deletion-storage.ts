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

/** What a deleted account still has stored (migrations 20261130110000, 20261201110000 and 20261201120000). */
const CLEANUPS = "account_storage_cleanups";
/**
 * An upload that started before the deletion can still land after it. The
 * record stays open this long past the deletion, then one more confirmed sweep
 * closes it.
 */
const LATE_UPLOAD_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Every media id the account ever used, added to its cleanup record if it has
 * one. Each id is registered as its record is created (20261201120000), so this
 * does not depend on when the ids were last recorded: once the account is gone
 * it is complete. Null when the database did not confirm it.
 */
async function registeredMediaIds(admin: Admin, userId: string): Promise<string[] | null> {
  const { data, error } = await admin.rpc("account_cleanup_media_ids", { p_user_id: userId });
  return error || !Array.isArray(data) ? null : (data as string[]);
}

/**
 * Durably records the account's cleanup before its deletion is attempted, and
 * returns the recorded media ids. Null means nothing was confirmed as recorded:
 * never delete then. The database also refuses when the deletion itself could
 * not be recorded, or when a media id could be used twice (20261201110000) or
 * was registered without its owner (20261201120000).
 */
export async function prepareAccountCleanup(userId: string): Promise<string[] | null> {
  try {
    const admin = createAdminClient();
    const prepared = await admin.rpc("prepare_account_storage_cleanup", { p_user_id: userId });
    if (prepared.error || !Array.isArray(prepared.data)) return null;
    // Asked now so that a database which cannot answer it later is refused here.
    if (!(await registeredMediaIds(admin, userId))) return null;
    // Only a record that can be read back counts.
    const { data: row, error } = await admin.from(CLEANUPS).select("media_ids").eq("user_id", userId).maybeSingle();
    return error || !Array.isArray(row?.media_ids) ? null : (row.media_ids as string[]);
  } catch {
    return null;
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
 * open: not confirmed; nothing says the record is missing, so a retry can finish it.
 * unrecorded: the record was looked for and is not there.
 */
export type AccountCleanupOutcome = "finished" | "open" | "unrecorded";

/**
 * Finish a deleted account's Storage cleanup from its record, which first
 * receives every media id the account ever used, however late it was created or
 * hidden and whether or not the deletion itself recorded it. Scoped to that account's own folders and ids, and idempotent: safe to
 * repeat after any partial failure. Ids are never used again (20261201110000),
 * so a repeat that runs late cannot meet someone else's file.
 */
export async function finishAccountCleanup(userId: string): Promise<AccountCleanupOutcome> {
  try {
    const admin = createAdminClient();
    // Never sweep the folders of an account that still exists. Checked before
    // the ids are read: nothing can be created for the account after it.
    if ((await accountState(userId)) !== "gone") return "open";
    if (!(await registeredMediaIds(admin, userId))) return "open";
    const { data: row, error } = await admin
      .from(CLEANUPS)
      .select("user_id, media_ids, deleted_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return "open";
    if (!row) return "unrecorded";

    const startedAt = Date.now();
    // Still an intent: the deletion did not record its own time, so the upload
    // window starts at this sweep.
    const deletedAt = row.deleted_at === null ? startedAt : Date.parse(row.deleted_at);
    const windowEnds = deletedAt + LATE_UPLOAD_WINDOW_MS;
    if (!Array.isArray(row.media_ids) || Number.isNaN(windowEnds)) return "open";
    if (!(await removeAccountStorage(userId, row.media_ids as string[]))) return "open";

    // A record that could not be moved on stays due, so it is not finished.
    const written =
      startedAt >= windowEnds
        ? await admin.from(CLEANUPS).delete().eq("user_id", userId)
        : await admin
            .from(CLEANUPS)
            .update({ deleted_at: new Date(deletedAt).toISOString(), check_after: new Date(windowEnds).toISOString() })
            .eq("user_id", userId);
    return written.error ? "open" : "finished";
  } catch {
    return "open";
  }
}

/**
 * Best effort for a deleted account whose record was removed by something else
 * after it was prepared, from the prepared and registered ids. Never reported as
 * finished.
 */
export async function sweepUnrecordedAccount(userId: string, mediaIds: readonly string[]): Promise<void> {
  if ((await accountState(userId)) !== "gone") return;
  const registered = await registeredMediaIds(createAdminClient(), userId).catch(() => null);
  await removeAccountStorage(userId, [...new Set([...mediaIds, ...(registered ?? [])])]);
}

/**
 * Every deleted account whose cleanup is due now, or null when they could not
 * all be read. Pages by id, so no record depends on updating another to be seen.
 * The database leaves out accounts that still exist (an intent whose deletion
 * was refused).
 */
export async function dueAccountCleanups(): Promise<string[] | null> {
  try {
    const admin = createAdminClient();
    const ids: string[] = [];
    for (;;) {
      const { data, error } = await admin.rpc("due_account_storage_cleanups", {
        p_after: ids[ids.length - 1] ?? null,
        p_limit: PAGE,
      });
      if (error || !Array.isArray(data)) return null;
      if (data.length === 0) return ids;
      ids.push(...(data as string[]));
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
    // The deleted account's records are gone, and 20261201110000 refuses a used
    // id. A record with one of these ids was made before that rule, by someone
    // else: its hidden folder is not ours to clear.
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
