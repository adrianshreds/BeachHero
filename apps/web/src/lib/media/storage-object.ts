import { supabaseFetch } from "../supabase/fetch.ts";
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
 * A Storage object read through the authenticated endpoint with the caller's
 * own credential. Every call is a fresh, policy-checked request: no signed or
 * public URL is ever created, so nothing outlives the policy decision.
 */
export function storageObject({ origin, apiKey, token, path, contentType, length, etag, revision, validator, transport = fetch }: {
  origin: string;
  apiKey: string;
  token: () => Promise<string>;
  path: string;
  contentType: string;
  length: number;
  etag?: string;
  /** Validated Storage object version; pins every read to that revision. */
  revision?: string;
  /** Opaque client-facing validator; see renditionValidator. */
  validator?: string;
  transport?: typeof fetch;
}): DeliveryObject {
  const get = supabaseFetch(origin, transport);
  const url = new URL(`/storage/v1/object/authenticated/media/${path.split("/").map(encodeURIComponent).join("/")}`, origin);
  if (revision) url.searchParams.set("versionId", revision);
  return {
    contentType, length, etag, validator,
    async open(range, signal) {
      // Renewing a credential must not outlive the caller or the transfer.
      const credential = await untilAborted(signal, token());
      const headers: Record<string, string> = {
        apikey: apiKey, authorization: `Bearer ${credential}`, "accept-encoding": "identity",
        "cache-control": "no-cache",
      };
      if (etag) headers["if-match"] = etag;
      if (range) headers.range = `bytes=${range.start}-${range.end}`;
      return get(url, { headers, signal });
    },
  };
}
