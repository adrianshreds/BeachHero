import "server-only";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { pinnedFetch } from "../loopback-policy";
import { storageObject, untilAborted } from "../media/storage-object";
import { renditionValidator } from "../media/validator";
import type { DeliveryObject } from "../media/stream-delivery";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "./env";
import { getPublishedMediaReader } from "./media-reader";
import { getViewerAccessToken } from "./server";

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

export function guestClient() {
  const origin = getPublicSupabaseUrl();
  return createSupabaseClient(origin, getPublicSupabaseKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(origin) },
  });
}

/**
 * Resolves what this viewer may read right now. The visitor's own session
 * decides eligibility. Published bytes are then located by the server-only
 * reader, which checks the same facts again and returns only the validated
 * public rendition, never the original. Nothing returned names the owner. An
 * object path is used only for the owner of a draft and for moderators.
 */
export async function resolveDelivery(visitor: SupabaseClient, id: string, signal: AbortSignal): Promise<Delivery> {
  try {
    return await lookupDelivery(visitor, id, signal);
  } catch {
    // A cancelled or timed-out lookup, or a failed credential renewal: ask the client to retry.
    return { state: "unavailable" };
  }
}

async function lookupDelivery(visitor: SupabaseClient, id: string, signal: AbortSignal): Promise<Delivery> {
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
    // Credential issuance is part of the lookup: it ends with the caller or the lookup deadline.
    const token = await untilAborted(signal, getViewerAccessToken());
    if (!token || !target.private_path) return { state: "missing" };
    return { ...base, object: storageObject({
      origin: getPublicSupabaseUrl(), apiKey: getPublicSupabaseKey(), token: async () => token,
      path: target.private_path, contentType: target.content_type, length, revision: target.revision,
      validator: renditionValidator(target.delivery_key, target.revision, length),
    }) };
  }

  const reader = await untilAborted(signal, getPublishedMediaReader());
  if (!reader) return { state: "unavailable" };
  const found = await reader.client.rpc("published_media_rendition", { p_media_id: id })
    .abortSignal(signal).maybeSingle<Rendition>();
  if (found.error) return { state: "unavailable" };
  if (!found.data) return { state: "missing" };
  // The two lookups are separate transactions: the rendition must still be the
  // one the visitor-side lookup validated, otherwise ask the client to retry.
  const size = Number(found.data.byte_size);
  if (found.data.revision !== target.revision || size !== length || found.data.content_type !== target.content_type) {
    return { state: "unavailable" };
  }
  return { ...base, object: storageObject({
    origin: reader.origin, apiKey: reader.apiKey, token: reader.token, path: found.data.storage_path,
    contentType: found.data.content_type, length: size, revision: found.data.revision,
    validator: renditionValidator(target.delivery_key, found.data.revision, size),
  }) };
}
