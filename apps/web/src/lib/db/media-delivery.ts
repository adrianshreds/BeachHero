import "server-only";
import { fileObject, strongEtag, untilAborted } from "../media/storage-object.ts";
import { renditionValidator } from "../media/validator.ts";
import type { DeliveryObject } from "../media/stream-delivery.ts";
import { mediaStore } from "../storage/index.ts";
import type { ObjectStore } from "../storage/object-store.ts";
import type { Db } from "./types.ts";
import { publishedReaderDb } from "./server.ts";

export type Delivery =
  /** `key` and `revision` identify the delivered object without naming an owner or path. */
  | { state: "ready"; kind: "photo" | "clip"; audience: "public" | "owner" | "moderator"; key: string; revision: string; object: DeliveryObject }
  /** Publicly eligible, but its public rendition is not ready yet. */
  | { state: "preparing"; kind: "photo" | "clip" }
  /** Hidden, deleting, unknown and not visible to this viewer all look the same. */
  | { state: "missing" }
  | { state: "unavailable" };

type Target = {
  state: "ready" | "preparing"; delivery_key: string | null; kind: "photo" | "clip"; content_type: string | null;
  byte_length: number | string | null; revision: string | null; audience: "public" | "owner" | "moderator";
  private_path: string | null;
};

type Rendition = { storage_path: string; content_type: string; byte_size: number | string; revision: string };
type Registered = { id: string; version: string | null; size: string | null; etag: string | null };

type Deps = { store?: ObjectStore; reader?: Db };

/**
 * Resolves what this viewer may read right now. The visitor's own role decides eligibility.
 * Published bytes are then located by the server-only reader role, which checks the same facts
 * again and returns only the validated public rendition, never the original. Nothing returned
 * names the owner. An object path is used only for the owner of a draft and for moderators, and
 * only to find the registry row (the file id) under that person's own policies.
 */
export async function resolveDelivery(visitor: Db, id: string, signal: AbortSignal, deps: Deps = {}): Promise<Delivery> {
  try {
    return await lookupDelivery(visitor, id, signal, deps);
  } catch {
    // A cancelled or timed-out lookup: ask the client to retry.
    return { state: "unavailable" };
  }
}

// The registry row of one stored file, read under the caller's policies. Null when the policies
// show none, so a hidden or deleted file is simply absent.
async function registered(db: Db, path: string, signal: AbortSignal): Promise<Registered | null> {
  const found = await untilAborted(signal, db.query<Registered>(
    `select id::text as id, version, metadata->>'size' as size, metadata->>'eTag' as etag
       from storage.objects where bucket_id = 'media' and name = $1`,
    [path], { signal, operation: "object.get_authenticated" }));
  if (found.error) throw new Error("registry lookup failed");
  return found.data?.length === 1 ? found.data[0] : null;
}

async function lookupDelivery(visitor: Db, id: string, signal: AbortSignal, deps: Deps): Promise<Delivery> {
  const store = deps.store ?? mediaStore();
  const lookup = await visitor.rpc("media_delivery_target", { p_media_id: id }).abortSignal(signal).maybeSingle<Target>();
  if (lookup.error) return { state: "unavailable" };
  const target = lookup.data;
  if (!target) return { state: "missing" };
  if (target.state === "preparing") return { state: "preparing", kind: target.kind };

  const length = Number(target.byte_length);
  if (!target.delivery_key || !target.content_type || !target.revision || !Number.isSafeInteger(length) || length < 1) {
    return { state: "unavailable" };
  }
  const base = { state: "ready" as const, kind: target.kind, audience: target.audience, key: target.delivery_key, revision: target.revision };

  if (target.audience !== "public") {
    if (!target.private_path) return { state: "missing" };
    const row = await registered(visitor, target.private_path, signal);
    if (!row || Number(row.size) !== length) return { state: "missing" };
    return { ...base, object: fileObject({
      store, kind: "original", id: row.id, contentType: target.content_type, length,
      etag: strongEtag(row.etag) ?? undefined,
      validator: renditionValidator(target.delivery_key, target.revision, length),
      // A moderator's review of a hidden item reads the file where the hide moved it.
      quarantined: target.audience === "moderator",
    }) };
  }

  const reader = deps.reader ?? publishedReaderDb();
  const found = await reader.rpc("published_media_rendition", { p_media_id: id })
    .abortSignal(signal).maybeSingle<Rendition>();
  if (found.error) return { state: "unavailable" };
  if (!found.data) return { state: "missing" };
  // The two lookups are separate transactions: the rendition must still be the
  // one the visitor-side lookup validated, otherwise ask the client to retry.
  const size = Number(found.data.byte_size);
  if (found.data.revision !== target.revision || size !== length || found.data.content_type !== target.content_type) {
    return { state: "unavailable" };
  }
  const row = await registered(reader, found.data.storage_path, signal);
  if (!row || row.id !== found.data.revision || Number(row.size) !== size) return { state: "unavailable" };
  return { ...base, object: fileObject({
    store, kind: "rendition", id: row.id, contentType: found.data.content_type, length: size,
    etag: strongEtag(row.etag) ?? undefined,
    validator: renditionValidator(target.delivery_key, found.data.revision, size),
  }) };
}
