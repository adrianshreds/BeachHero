import type { Db, DbError } from "./types.ts";
import type { ObjectKind, ObjectStore, StoredFile } from "../storage/object-store.ts";

/**
 * Stores one file and registers it. The bytes land first (put leaves nothing behind on failure),
 * then the registry row is inserted under the caller's policies. A row the database definitely
 * refused removes the file again, so an upload the policies reject leaves no bytes. When the answer
 * is lost instead (the connection drops, possibly after the commit went through), the row may exist,
 * so the file stays: the store's sweep removes it after the grace period only if no row accepted it.
 * A crash between the two steps also leaves an unregistered file for the sweep.
 */
export async function putAndRegister(args: {
  store: ObjectStore;
  db: Db;
  kind: ObjectKind;
  /** Logical path in the `media` bucket; the policies read it. */
  path: string;
  /** The account that owns the file. */
  owner: string;
  contentType: string;
  body: ReadableStream<Uint8Array>;
  maxBytes: number;
  expectedSize?: number;
  signal?: AbortSignal;
}): Promise<{ ok: true; id: string; file: StoredFile } | { ok: false; reason: "exists" | "quota" | "refused" | "failed"; error?: DbError | Error }> {
  const id = crypto.randomUUID();
  let file: StoredFile;
  try {
    file = await args.store.put(args.kind, id, args.body, {
      maxBytes: args.maxBytes, expectedSize: args.expectedSize, signal: args.signal,
    });
  } catch (error) {
    return { ok: false, reason: "failed", error: error as Error };
  }
  const inserted = await args.db.query(
    `insert into storage.objects (id, bucket_id, name, owner, owner_id, metadata)
     values ($1::uuid, 'media', $2, $3::uuid, $3::text, $4::jsonb)`,
    [id, args.path, args.owner, JSON.stringify({ size: file.size, mimetype: args.contentType, eTag: file.etag })],
  );
  if (inserted.error) {
    if (!definitelyNotCommitted(inserted.error)) return { ok: false, reason: "failed", error: inserted.error };
    await args.store.remove(args.kind, id).catch(() => undefined);
    return { ok: false, reason: inserted.error.code === "23505" ? "exists" : inserted.error.code === "53400" ? "quota" : "refused", error: inserted.error };
  }
  return { ok: true, id, file };
}

/**
 * True only when PostgreSQL itself answered the statement or its commit with an error, which rolls
 * the transaction back. Anything else leaves the outcome unknown: no SQLSTATE or a Node error code
 * (a dropped socket, a timeout, EPIPE, the client's own ABORT), a connection exception (class 08),
 * an operator intervention such as a shutdown or cancel (57), a system error (58), an internal
 * error (XX), or 40003 statement_completion_unknown, which PostgreSQL itself uses to say it cannot
 * tell whether the commit happened.
 */
export function definitelyNotCommitted(error: DbError): boolean {
  const code = error.code ?? "";
  if (!/^(?:[0-9]{2}|F0|HV|P0)[0-9A-Z]{3}$/.test(code)) return false;
  if (code === "40003") return false;
  return !["08", "57", "58"].includes(code.slice(0, 2));
}
