// Operator-only removal of one account and everything it uploaded. Runs as the database
// operator (the local postgres login), never as the application. Order matters so files are
// never orphaned and rows never outlive their files:
//   1. begin_account_deletion: refuse any new draft row or upload for the owner (waiting for ones
//      already in progress to commit) and mark the owner's media as being deleting, in one
//      transaction (leaves every view at once),
//   2. remove every stored file of the owner from disk (originals and public copies, live or
//      quarantined) and then its registry row, and confirm the folder is empty,
//   3. delete the media rows (reports go with them; the moderation audit keeps media_id and
//      media_owner_id) once Postgres confirms that the owner's folder has no registry rows,
//   4. finish the canonical account, including the linked Better Auth user.
// Safe to re-run after a failure at any step.
import type { ObjectKind, ObjectStore } from "../../src/lib/storage/object-store.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Operator = { query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }> };

export type CleanupReport = { mediaRows: number; filesRemoved: number; accountDeleted: boolean };

export async function deleteAccountAndMedia(operator: Operator, store: ObjectStore, userId: string): Promise<CleanupReport> {
  if (!UUID.test(userId)) throw new Error("userId must be a UUID");

  await operator.query("select public.begin_account_deletion($1)", [userId]);

  const files = await operator.query<{ id: string; kind: ObjectKind }>(
    `select o.id::text as id,
            case when exists (select 1 from beachhero_private.media_renditions r
                               where r.object_id = o.id or r.storage_path = o.name)
                 then 'rendition' else 'original' end as kind
       from storage.objects o
      where o.bucket_id = 'media' and o.name like $1 || '/%'`, [userId]);
  let filesRemoved = 0;
  for (const { id, kind } of files.rows) {
    // Disk first, then the row: a failure in between leaves a row that a re-run removes.
    if (await store.remove(kind, id) === "removed") filesRemoved++;
    await operator.query("delete from storage.objects where id = $1 and bucket_id = 'media'", [id]);
  }
  const left = await operator.query("select 1 from storage.objects where bucket_id = 'media' and name like $1 || '/%'", [userId]);
  if (left.rowCount) throw new Error(`${left.rowCount} stored file(s) remain in ${userId}/; nothing else was deleted`);

  const media = await operator.query<{ count: number }>("select public.finish_account_media_deletion($1) as count", [userId]);
  const done = await operator.query<{ done: boolean }>("select public.finish_canonical_account_deletion($1) as done", [userId]);
  return { mediaRows: Number(media.rows[0].count), filesRemoved, accountDeleted: done.rows[0].done === true };
}
