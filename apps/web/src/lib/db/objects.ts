import type { Db, DbError } from "./types.ts";
import type { ObjectKind, ObjectStore, StoredFile } from "../storage/object-store.ts";

/**
 * Stores one file and registers it. The bytes land first (put leaves nothing behind on failure),
 * then the registry row is inserted under the caller's policies. A refused row removes the file
 * again, so an upload the policies reject leaves no bytes. A crash between the two steps leaves
 * an unregistered file, which the store's sweep removes once it is older than the grace period.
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
    await args.store.remove(args.kind, id).catch(() => undefined);
    return { ok: false, reason: inserted.error.code === "23505" ? "exists" : inserted.error.code === "53400" ? "quota" : "refused", error: inserted.error };
  }
  return { ok: true, id, file };
}
