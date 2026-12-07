import type { ObjectKind, ObjectStore } from "../storage/object-store.ts";
import type { DeliveryObject } from "./stream-delivery.ts";

/** A quoted strong validator, or null when the stored value cannot validate a revision. */
export function strongEtag(value: unknown): string | null {
  if (typeof value !== "string" || value.startsWith("W/")) return null;
  const quoted = value.startsWith('"') ? value : `"${value}"`;
  return /^"[!#-~]{1,128}"$/.test(quoted) ? quoted : null;
}

/** Settles with the promise, or rejects as soon as the signal aborts. */
export function untilAborted<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * A file on the server's own disk, read for one already authorized request. There is no URL to it:
 * every call opens the file afresh, so a hide or a delete stops the next request at once. A transfer
 * that already holds the file open may finish; the transfer deadline in stream-delivery bounds it.
 * Files are immutable and named by id, so the id is the revision and nothing needs pinning.
 */
export function fileObject({ store, kind, id, contentType, length, etag, validator, quarantined }: {
  store: ObjectStore;
  kind: ObjectKind;
  id: string;
  contentType: string;
  length: number;
  /** Strong SHA-256 tag recorded when the file was stored, when the caller has it. */
  etag?: string;
  /** Opaque client-facing validator; see renditionValidator. */
  validator?: string;
  /** Moderator review of a hidden item: also read the file from quarantine. Authorize that audience first. */
  quarantined?: boolean;
}): DeliveryObject {
  return {
    contentType, length, etag, validator,
    open(range, signal) {
      return store.open(kind, id, { size: length, etag, contentType }, range, signal, quarantined ? { quarantined: true } : undefined);
    },
  };
}
