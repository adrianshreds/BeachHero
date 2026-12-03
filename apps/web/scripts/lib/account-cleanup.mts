// Operator-only removal of one account and everything it uploaded, using the
// service-role client. Order matters so bytes are never orphaned:
//   1. begin_account_deletion: refuse any new draft row or upload for the
//      owner (waiting for ones already in progress to commit) and mark the
//      owner's media as being deleted, in one transaction (leaves every view
//      at once; see migration 20261202020000),
//   2. remove every stored file in the owner's folder through the Storage API,
//      and confirm the folder is empty,
//   3. delete the media rows (reports go with them; the moderation audit
//      keeps media_id and media_owner_id), once Postgres confirms that the
//      marked owner's folder contains no Storage objects,
//   4. delete the Auth user (media.owner_id is ON DELETE RESTRICT, so this
//      step fails loudly if any media row was missed).
//   5. finalize the canonical account, including the linked Better Auth user.
// Safe to re-run after a failure at any step.
import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "media";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function listFolder(admin: SupabaseClient, userId: string): Promise<string[]> {
  const names: string[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await admin.storage.from(BUCKET).list(userId, { limit: 100, offset });
    if (error) throw new Error(`listing ${userId}/ failed: ${error.message}`);
    for (const f of data ?? []) names.push(`${userId}/${f.name}`);
    if (!data || data.length < 100) return names;
  }
}

export type CleanupReport = { mediaRows: number; filesRemoved: number; userDeleted: boolean };

export async function deleteAccountAndMedia(admin: SupabaseClient, userId: string): Promise<CleanupReport> {
  if (!UUID.test(userId)) throw new Error("userId must be a UUID");

  const marked = await admin.rpc("begin_account_deletion", { p_user_id: userId });
  if (marked.error) throw new Error(`starting account deletion failed: ${marked.error.message}`);

  const rows = await admin.from("media").select("storage_path").eq("owner_id", userId);
  if (rows.error) throw new Error(`reading media failed: ${rows.error.message}`);
  const rowPaths = (rows.data ?? []).map((r) => r.storage_path as string);

  const paths = [...new Set([...rowPaths, ...(await listFolder(admin, userId))])];
  let filesRemoved = 0;
  for (let i = 0; i < paths.length; i += 100) {
    const batch = paths.slice(i, i + 100);
    const { data, error } = await admin.storage.from(BUCKET).remove(batch);
    if (error) throw new Error(`removing files failed: ${error.message}`);
    filesRemoved += data?.length ?? 0;
  }
  const left = await listFolder(admin, userId);
  if (left.length > 0) throw new Error(`${left.length} stored file(s) remain in ${userId}/; nothing else was deleted`);

  const del = await admin.rpc("finish_account_media_deletion", { p_user_id: userId });
  if (del.error) throw new Error(`deleting media rows failed: ${del.error.message}`);
  if (typeof del.data !== "number") throw new Error("deleting media rows did not return a count");

  const user = await admin.auth.admin.deleteUser(userId);
  if (user.error && user.error.status !== 404) throw new Error(`deleting the user failed: ${user.error.message}`);

  const account = await admin.rpc("finish_canonical_account_deletion", { p_user_id: userId });
  if (account.error) throw new Error(`deleting the canonical account failed: ${account.error.message}`);
  return { mediaRows: del.data, filesRemoved, userDeleted: account.data === true };
}
