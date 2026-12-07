// The published-media expiry steps, one item at a time and each one repeatable: mark (the item
// leaves every view), remove each file and then its registry row, delete the row once no file
// remains. The same order as the owner's own deletion; only beachhero_private.expire_media_* and the
// two read functions are called. The database refuses anything that is not due (including anything
// published less than 29 days ago), whatever this code asks.
import type { ObjectKind, ObjectStore } from "../../src/lib/storage/object-store.ts";
import { errorKind } from "./draft-expiry.mts";

export { errorKind };

type Sql = { query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }> };

/** BEACHHERO_MEDIA_EXPIRY: `apply` deletes, `dry-run` (also when unset) only reports, `off` does nothing. */
export type ExpiryMode = "apply" | "dry-run" | "off";

/** The mode from the environment value; null for anything else (a typo must never delete). */
export function expiryMode(value: string | undefined): ExpiryMode | null {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "") return "dry-run";
  return normalized === "apply" || normalized === "dry-run" || normalized === "off" ? normalized : null;
}

export const DEFAULT_LIMIT = 50;
export const DEFAULT_MAX_DUE = 100;

export type DueItem = { mediaId: string; publishedAt: string; expiresAt: string; fileKinds: string[] };

export type ExpiryReport = {
  /** Items due in the whole library, and all published and hidden items. */
  due: number;
  total: number;
  /** Why nothing was deleted, when the tripwire refused the run. */
  refused: null | "max_due" | "library_share";
  /** Items taken this run (at most the limit). */
  listed: number;
  expired: number;
  /** Items someone else (the owner, an account deletion) finished first. */
  gone: number;
  files: number;
  failed: number;
};

/** The tripwire: more due than the operator expects, or (with at least 10 due) more than half the library. */
export function tripwire(due: number, total: number, maxDue: number): ExpiryReport["refused"] {
  if (due > maxDue) return "max_due";
  if (due >= 10 && due * 2 > total) return "library_share";
  return null;
}

function iso(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function expirePublishedMedia(
  db: Sql, store: Pick<ObjectStore, "remove">,
  { limit, maxDue, apply, onItem, onFailure }: {
    limit: number; maxDue: number; apply: boolean;
    /** Called for each due item taken this run (dry run and apply alike): id, dates and file kinds only. */
    onItem?: (item: DueItem) => void;
    /** Called for each item that could not be finished, with its id and the kind of error (never its text). */
    onFailure?: (mediaId: string, kind: string) => void;
  },
): Promise<ExpiryReport> {
  const { rows: [overview] } = await db.query<{ due: string | number; total: string | number }>(
    "select due, total from beachhero_private.expiry_overview()");
  const due = Number(overview?.due ?? 0), total = Number(overview?.total ?? 0);
  const report: ExpiryReport = { due, total, refused: tripwire(due, total, maxDue), listed: 0, expired: 0, gone: 0, files: 0, failed: 0 };
  // A refused apply lists nothing; a dry run still lists, so the operator can review before raising --max-due.
  if ((report.refused && apply) || due === 0) return report;

  const { rows } = await db.query<{ media_id: string; published_at: unknown; expires_at: unknown; file_kinds: string[] | null }>(
    "select media_id, published_at, expires_at, file_kinds from beachhero_private.due_published_media($1::integer)", [limit]);
  report.listed = rows.length;
  for (const row of rows) {
    onItem?.({ mediaId: row.media_id, publishedAt: iso(row.published_at), expiresAt: iso(row.expires_at), fileKinds: row.file_kinds ?? [] });
  }
  if (!apply || report.refused) return report;

  for (const { media_id } of rows) {
    try {
      const marked = await db.query<{ state: string }>("select beachhero_private.expire_media_begin($1::uuid) as state", [media_id]);
      const state = marked.rows[0]?.state;
      if (state === "gone") { report.gone++; continue; }
      if (state !== "marked") continue;
      const listed = await db.query<{ kind: ObjectKind; object_id: string }>(
        "select kind, object_id from beachhero_private.expire_media_files($1::uuid)", [media_id]);
      let finishedElsewhere = false;
      for (const { kind, object_id } of listed.rows) {
        if (await store.remove(kind, object_id) === "removed") report.files++;
        const removed = await db.query<{ state: string }>(
          "select beachhero_private.expire_media_file_removed($1::uuid, $2::uuid) as state", [media_id, object_id]);
        if (removed.rows[0]?.state === "gone") { finishedElsewhere = true; break; }
      }
      if (finishedElsewhere) { report.gone++; continue; }
      const finished = await db.query<{ state: string }>("select beachhero_private.expire_media_finish($1::uuid) as state", [media_id]);
      if (finished.rows[0]?.state === "expired") report.expired++;
      else if (finished.rows[0]?.state === "gone") report.gone++;
    } catch (error) {
      report.failed++;
      onFailure?.(media_id, errorKind(error));
    }
  }
  return report;
}
