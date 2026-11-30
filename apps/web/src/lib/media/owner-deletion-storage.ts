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
 * "not confirmed", and the caller must then keep the database record.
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
  const { data, error } = await bucket.list(folder, { limit: PAGE, search: file });
  if (error || !data) throw error ?? new Error("storage listing unavailable");
  return data
    .filter((e) => e.id !== null && (e.name === file || e.name.startsWith(`${file}.revoked-`)))
    .map((e) => `${folder}/${e.name}`);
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

/** True only when the account's folders and its hidden originals are confirmed empty. */
export async function removeAccountStorage(userId: string, mediaIds: readonly string[]): Promise<boolean> {
  try {
    if (!UUID_RE.test(userId) || !mediaIds.every((id) => UUID_RE.test(id))) return false;
    const { storage } = createAdminClient();
    for (const name of OWNER_BUCKETS) {
      const bucket = storage.from(name);
      if (!(await clear(bucket, () => listTree(bucket, userId)))) return false;
    }
    const hidden = storage.from("media-private");
    for (const id of mediaIds) {
      if (!(await clear(hidden, () => listTree(hidden, `${HIDDEN_MEDIA_PREFIX}/${id}`)))) return false;
    }
    return true;
  } catch {
    return false;
  }
}
