// The draft expiry steps, one draft at a time and each one repeatable: mark (the draft leaves every
// view and takes no upload), remove each file and then its registry row, delete the draft row once no
// file remains. Only beachhero_private.expire_draft_* functions are called.
import type { ObjectKind, ObjectStore } from "../../src/lib/storage/object-store.ts";

type Sql = { query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }> };

/** The error's class and, for a database or file error, its code: enough to act on, nothing that can hold a path or a URL. */
export function errorKind(error: unknown) {
  if (!(error instanceof Error)) return "unknown";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,32}$/.test(code) ? `${error.constructor.name} ${code}` : error.constructor.name;
}

export async function expireStaleDrafts(
  db: Sql, store: Pick<ObjectStore, "remove">,
  { olderThanHours, limit, apply, onFailure }: {
    olderThanHours: number; limit: number; apply: boolean;
    /** Called for each draft that could not be finished, with its id and the kind of error (never its text). */
    onFailure?: (mediaId: string, kind: string) => void;
  },
) {
  const window = `${Math.max(1, olderThanHours)} hours`;
  const { rows: stale } = await db.query<{ media_id: string }>(
    "select media_id from beachhero_private.stale_drafts($1::interval, $2::integer)", [window, limit]);
  if (!apply) return { drafts: stale.length, files: 0, failed: 0 };
  let drafts = 0, files = 0, failed = 0;
  for (const { media_id } of stale) {
    try {
      const marked = await db.query<{ state: string }>("select beachhero_private.expire_draft_begin($1::uuid, $2::interval) as state", [media_id, window]);
      if (marked.rows[0]?.state !== "marked") continue;
      const listed = await db.query<{ kind: ObjectKind; object_id: string }>(
        "select kind, object_id from beachhero_private.expire_draft_files($1::uuid)", [media_id]);
      for (const { kind, object_id } of listed.rows) {
        if (await store.remove(kind, object_id) === "removed") files++;
        await db.query("select beachhero_private.expire_draft_file_removed($1::uuid, $2::uuid)", [media_id, object_id]);
      }
      const finished = await db.query<{ state: string }>("select beachhero_private.expire_draft_finish($1::uuid) as state", [media_id]);
      if (finished.rows[0]?.state === "expired") drafts++;
    } catch (error) {
      failed++;
      onFailure?.(media_id, errorKind(error));
    }
  }
  return { drafts, files, failed };
}
