import { pinnedFetch } from "../loopback-policy.ts";
import type { DeliveryObject } from "./stream-delivery.ts";

/** A quoted strong validator, or null when the stored value cannot validate a revision. */
export function strongEtag(value: unknown): string | null {
  if (typeof value !== "string" || value.startsWith("W/")) return null;
  const quoted = value.startsWith('"') ? value : `"${value}"`;
  return /^"[!#-~]{1,128}"$/.test(quoted) ? quoted : null;
}

/**
 * A Storage object read through the authenticated endpoint with the caller's
 * own credential. Every call is a fresh, policy-checked request: no signed or
 * public URL is ever created, so nothing outlives the policy decision.
 */
export function storageObject({ origin, apiKey, token, path, contentType, length, etag, revision, transport = fetch }: {
  origin: string;
  apiKey: string;
  token: () => Promise<string>;
  path: string;
  contentType: string;
  length: number;
  etag?: string;
  /** Validated Storage object version; pins every read to that revision. */
  revision?: string;
  transport?: typeof fetch;
}): DeliveryObject {
  const get = pinnedFetch(origin, transport);
  const url = new URL(`/storage/v1/object/authenticated/media/${path.split("/").map(encodeURIComponent).join("/")}`, origin);
  if (revision) url.searchParams.set("versionId", revision);
  return {
    contentType, length, etag,
    async open(range, signal) {
      const headers: Record<string, string> = {
        apikey: apiKey, authorization: `Bearer ${await token()}`, "accept-encoding": "identity",
        "cache-control": "no-cache",
      };
      if (etag) headers["if-match"] = etag;
      if (range) headers.range = `bytes=${range.start}-${range.end}`;
      return get(url, { headers, signal });
    },
  };
}
