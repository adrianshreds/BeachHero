// The published-media expiry steps, one item at a time and each one repeatable: mark (the item
// leaves every view), remove each file and then its registry row, delete the row once no file
// remains. The same order as the owner's own deletion; only beachhero_private.expire_media_* and the
// two read functions are called. The database refuses anything that is not due (including anything
// published less than 29 days ago), whatever this code asks.
//
// One run walks the whole due set in batches (up to maxItems), so a busy day does not build a backlog.
// The tripwire judges the whole due set at the start of the run; only an operator who states the exact
// due count (acceptDue) can pass it, for that run only.
import type { ObjectKind, ObjectStore } from "../../src/lib/storage/object-store.ts";
import { errorKind } from "./draft-expiry.mts";

export { errorKind };

type Sql = { query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }> };

/** BEACHHERO_MEDIA_EXPIRY: `apply` deletes, `dry-run` (also when unset or empty) only reports, `off` deletes nothing. */
export type ExpiryMode = "apply" | "dry-run" | "off";

/** The mode from the environment value, exact text only; null for anything else (a typo or stray space must never delete). */
export function expiryMode(value: string | undefined): ExpiryMode | null {
  if (value === undefined || value === "") return "dry-run";
  return value === "apply" || value === "dry-run" || value === "off" ? value : null;
}

/** Items per database round trip. */
export const DEFAULT_BATCH = 50;
/** Items one run may take in all. */
export const DEFAULT_MAX_ITEMS = 500;
/** More due than this in the whole library refuses the run. Small at launch; raise it as the library grows. */
export const DEFAULT_MAX_DUE = 10;
/** The share rule (more than half of all published and hidden items due at once) applies from this many due items. */
export const SHARE_MIN_DUE = 3;

export type DueItem = { mediaId: string; publishedAt: string; expiresAt: string; fileKinds: string[] };
export type Refusal = "max_due" | "library_share" | "accept_mismatch";

export type ExpiryReport = {
  /** Items due in the whole library at the start, and all published and hidden items. */
  due: number;
  total: number;
  /** Why nothing was deleted, when the run was refused. */
  refused: null | Refusal;
  /** The tripwire rule an operator's exact --accept-due passed for this run. */
  overridden: null | "max_due" | "library_share";
  /** Items taken this run (at most maxItems), and in how many batches. */
  listed: number;
  batches: number;
  expired: number;
  /** Items someone else (the owner, an account deletion) finished first. */
  gone: number;
  files: number;
  failed: number;
  /** Due items more than 36 hours past their date that are still stored, after this run. */
  overdue: number;
};

/** The tripwire: more due than the operator expects, or (with at least SHARE_MIN_DUE due) more than half the library. */
export function tripwire(due: number, total: number, maxDue: number): "max_due" | "library_share" | null {
  if (due > maxDue) return "max_due";
  if (due >= SHARE_MIN_DUE && due * 2 > total) return "library_share";
  return null;
}

function iso(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

async function overview(db: Sql) {
  const { rows: [row] } = await db.query<{ due: string | number; total: string | number; overdue: string | number }>(
    "select due, total, overdue from beachhero_private.expiry_overview()");
  return { due: Number(row?.due ?? 0), total: Number(row?.total ?? 0), overdue: Number(row?.overdue ?? 0) };
}

/** Counts only, for a run that deletes nothing (mode off): is anything overdue? */
export async function expiryOverview(db: Sql) {
  return overview(db);
}

export async function expirePublishedMedia(
  db: Sql, store: Pick<ObjectStore, "remove">,
  { batch = DEFAULT_BATCH, maxItems = DEFAULT_MAX_ITEMS, maxDue, acceptDue, apply, onItem, onFailure }: {
    batch?: number; maxItems?: number; maxDue: number;
    /** The operator's statement of the exact due count; it passes the tripwire for this run only when it matches. */
    acceptDue?: number;
    apply: boolean;
    /** Called for each due item taken this run (dry run and apply alike): id, dates and file kinds only. */
    onItem?: (item: DueItem) => void;
    /** Called for each item that could not be finished, with its id and the kind of error (never its text). */
    onFailure?: (mediaId: string, kind: string) => void;
  },
): Promise<ExpiryReport> {
  const start = await overview(db);
  const report: ExpiryReport = { due: start.due, total: start.total, refused: null, overridden: null,
    listed: 0, batches: 0, expired: 0, gone: 0, files: 0, failed: 0, overdue: start.overdue };
  const rule = tripwire(start.due, start.total, maxDue);
  if (acceptDue !== undefined) {
    if (acceptDue !== start.due) report.refused = "accept_mismatch";
    else report.overridden = rule;
  } else {
    report.refused = rule;
  }
  // A refused apply lists nothing; a dry run still lists, so the operator can review before accepting.
  if ((report.refused && apply) || start.due === 0) return report;

  let cursor: { expires: string; id: string } | null = null;
  while (report.listed < maxItems) {
    const { rows }: { rows: { media_id: string; published_at: unknown; expires_at: unknown; expires_key: string; file_kinds: string[] | null }[] } = await db.query(
      // The cursor goes back as the database's own text, so microseconds survive the round trip.
      "select media_id, published_at, expires_at, expires_at::text as expires_key, file_kinds from beachhero_private.due_published_media($1::integer, $2::timestamptz, $3::uuid)",
      [Math.min(batch, maxItems - report.listed), cursor?.expires ?? null, cursor?.id ?? null]);
    if (rows.length === 0) break;
    report.batches++;
    report.listed += rows.length;
    const last = rows[rows.length - 1];
    cursor = { expires: last.expires_key, id: last.media_id };
    for (const row of rows) {
      onItem?.({ mediaId: row.media_id, publishedAt: iso(row.published_at), expiresAt: iso(row.expires_at), fileKinds: row.file_kinds ?? [] });
    }
    if (!apply || report.refused) continue;
    for (const { media_id } of rows) await expireOne(db, store, media_id, report, onFailure);
  }
  if (apply && !report.refused) report.overdue = (await overview(db)).overdue;
  return report;
}

async function expireOne(db: Sql, store: Pick<ObjectStore, "remove">, mediaId: string, report: ExpiryReport,
  onFailure?: (mediaId: string, kind: string) => void) {
  try {
    const marked = await db.query<{ state: string }>("select beachhero_private.expire_media_begin($1::uuid) as state", [mediaId]);
    const state = marked.rows[0]?.state;
    if (state === "gone") { report.gone++; return; }
    if (state !== "marked") return;
    const listed = await db.query<{ kind: ObjectKind; object_id: string }>(
      "select kind, object_id from beachhero_private.expire_media_files($1::uuid)", [mediaId]);
    for (const { kind, object_id } of listed.rows) {
      if (await store.remove(kind, object_id) === "removed") report.files++;
      const removed = await db.query<{ state: string }>(
        "select beachhero_private.expire_media_file_removed($1::uuid, $2::uuid) as state", [mediaId, object_id]);
      if (removed.rows[0]?.state === "gone") { report.gone++; return; }
    }
    const finished = await db.query<{ state: string }>("select beachhero_private.expire_media_finish($1::uuid) as state", [mediaId]);
    if (finished.rows[0]?.state === "expired") report.expired++;
    else if (finished.rows[0]?.state === "gone") report.gone++;
  } catch (error) {
    report.failed++;
    onFailure?.(mediaId, errorKind(error));
  }
}
