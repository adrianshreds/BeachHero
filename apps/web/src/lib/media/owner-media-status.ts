import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * HERO-45 owner media status reconciliation — read-only foundation.
 *
 * Reads the caller's own saved media state through the cookie-bound client:
 * RLS (`media_assets_owner_select`, `owner_publication_read`) plus an explicit
 * `photographer_id = caller` predicate (moderators can read every row via RLS,
 * so the owner predicate is what keeps this owner-scoped). No service role, no
 * writes, no finalize/publish/withdraw, and no storage path/bucket/object ids
 * are selected or returned.
 *
 * NOT A SNAPSHOT. The result is not atomic: it combines three separate reads
 * (owner `media_assets` row first, then the owner publication receipt and the
 * `public_media_eligible` RPC), each its own statement at its own instant.
 * Finalize, publish, owner withdrawal, moderator takedown or deletion can
 * commit between them, so `upload` and `publication` may describe different
 * moments (e.g. `upload: "uploading"` with `state: "public"`, or
 * `upload: "ready"` with `receipt: "blocked"`). Every field is only "what that
 * read saw", possibly already stale when the caller receives it.
 *
 * It does not finalize, publish, withdraw, retry or repair anything, and a
 * result never proves a finalize or publication completed (or did not).
 * Absence of a receipt and any error are never reported as "not public".
 */

export const OWNER_MEDIA_UPLOAD_STATES = [
  "uploading",
  "processing",
  "ready",
  "removed",
] as const;

export type OwnerMediaUploadState = (typeof OWNER_MEDIA_UPLOAD_STATES)[number];

/**
 * Owner publication receipt (`owner_media_publications`), detail only:
 * - `live`: published, not withdrawn, not blocked (may still be ineligible).
 * - `withdrawn`: owner withdrew; `blocked`: removal/takedown blocked republish.
 * - `none`: query succeeded with no row (legacy moderator publication has none).
 * - `unknown`: query failed, threw, or returned an unrecognized row.
 */
export type OwnerPublicationReceipt = "live" | "withdrawn" | "blocked" | "none" | "unknown";

/**
 * `state` comes only from `public.public_media_eligible(id)` — the same
 * definer check the public gallery uses. `public`/`not_public` require a
 * boolean result; any error, throw or non-boolean is `unknown`.
 * `receipt` and `state` are separate reads and may disagree (e.g. `live`
 * with `not_public` after a takedown, `none` with `public` after a publish).
 * `not_public` means "was not publicly eligible when read", not "is private".
 */
export type OwnerMediaPublication = {
  state: "public" | "not_public" | "unknown";
  receipt: OwnerPublicationReceipt;
};

/**
 * Always `"non_atomic"`: `upload` and `publication` are independent
 * observations, not one consistent state. Consumers must not combine them
 * into a single verdict ("finalized and private", "publish complete").
 */
export type OwnerMediaStatusConsistency = "non_atomic";

export type OwnerMediaStatusResult =
  | {
      /** Each field was confirmed by its own authoritative read; see `consistency`. */
      kind: "confirmed";
      mediaId: string;
      /** Observed by the first read (owner `media_assets` row). */
      upload: OwnerMediaUploadState;
      /** Observed by later, separate reads; may reflect a different moment than `upload`. */
      publication: OwnerMediaPublication;
      consistency: OwnerMediaStatusConsistency;
    }
  /** Input is not a canonical UUID; nothing was queried. */
  | { kind: "invalid_id" }
  /** Signed out, anonymous, or the backend refused the read (permission). */
  | { kind: "denied" }
  /** Owner-scoped read succeeded and returned no row (missing or not yours — RLS cannot tell apart). */
  | { kind: "not_found" }
  /** No trustworthy answer: transport/unexpected error or unrecognized row. */
  | { kind: "unknown"; stage: "auth" | "media" };

const MEDIA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isMediaUuid(value: unknown): value is string {
  return typeof value === "string" && MEDIA_UUID.test(value);
}

type ErrorLike = { code?: unknown; status?: unknown; name?: unknown } | null | undefined;

function isPermissionError(error: ErrorLike): boolean {
  // 42501 insufficient_privilege; PGRST301 rejected/expired JWT.
  return error?.code === "42501" || error?.code === "PGRST301";
}

function isMissingSessionError(error: ErrorLike): boolean {
  return (
    error?.name === "AuthSessionMissingError" || error?.status === 401 || error?.status === 403
  );
}

function isUploadState(value: unknown): value is OwnerMediaUploadState {
  return (OWNER_MEDIA_UPLOAD_STATES as readonly unknown[]).includes(value);
}

function classifyReceipt(row: unknown): OwnerPublicationReceipt {
  if (row === null) return "none";
  if (typeof row !== "object") return "unknown";
  const r = row as { published_at?: unknown; withdrawn_at?: unknown; blocked?: unknown };
  if (r.blocked === true) return "blocked";
  if (r.blocked !== false) return "unknown";
  if (typeof r.withdrawn_at === "string") return "withdrawn";
  if (r.withdrawn_at === null && typeof r.published_at === "string") return "live";
  return "unknown";
}

async function readReceipt(supabase: SupabaseClient, mediaId: string): Promise<OwnerPublicationReceipt> {
  try {
    const { data, error } = await supabase
      .from("owner_media_publications")
      .select("published_at, withdrawn_at, blocked")
      .eq("media_id", mediaId)
      .maybeSingle();
    if (error) return "unknown";
    return classifyReceipt(data ?? null);
  } catch {
    return "unknown";
  }
}

async function readEligibility(
  supabase: SupabaseClient,
  mediaId: string,
): Promise<OwnerMediaPublication["state"]> {
  try {
    const { data, error } = await supabase.rpc("public_media_eligible", { p_media_id: mediaId });
    if (error) return "unknown";
    if (data === true) return "public";
    if (data === false) return "not_public";
    return "unknown";
  } catch {
    return "unknown";
  }
}

export async function readOwnerMediaStatus(
  supabase: SupabaseClient,
  mediaId: string,
): Promise<OwnerMediaStatusResult> {
  if (!isMediaUuid(mediaId)) return { kind: "invalid_id" };

  let userId: string;
  try {
    const { data, error } = await supabase.auth.getUser();
    const user = data?.user ?? null;
    if (!user) {
      if (!error || isMissingSessionError(error)) return { kind: "denied" };
      return { kind: "unknown", stage: "auth" };
    }
    if (user.is_anonymous === true) return { kind: "denied" };
    userId = user.id;
  } catch {
    return { kind: "unknown", stage: "auth" };
  }

  let status: OwnerMediaUploadState;
  try {
    const { data, error } = await supabase
      .from("media_assets")
      .select("id, photographer_id, status")
      .eq("id", mediaId)
      .eq("photographer_id", userId)
      .maybeSingle();
    if (error) {
      return isPermissionError(error) ? { kind: "denied" } : { kind: "unknown", stage: "media" };
    }
    if (!data) return { kind: "not_found" };
    if (data.id !== mediaId || data.photographer_id !== userId || !isUploadState(data.status)) {
      return { kind: "unknown", stage: "media" };
    }
    status = data.status;
  } catch {
    return { kind: "unknown", stage: "media" };
  }

  // Separate statements after the media read: no shared transaction, so
  // concurrent writers can land between any of these observations.
  const [receipt, state] = await Promise.all([
    readReceipt(supabase, mediaId),
    readEligibility(supabase, mediaId),
  ]);

  return {
    kind: "confirmed",
    mediaId,
    upload: status,
    publication: { state, receipt },
    consistency: "non_atomic",
  };
}
