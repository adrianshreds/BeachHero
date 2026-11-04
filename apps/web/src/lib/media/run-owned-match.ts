import "server-only";

/**
 * Trusted HERO-24 → HERO-16 matching bridge.
 *
 * Verifies ownership + live consent; never grants matching_opt_in.
 * Opt-in is set only by the explicit consent submission action.
 */

import { matchFootageSearchRequest } from "@/lib/media/match-footage";
import { createClient } from "@/lib/supabase/server";

export type OwnedMatchStatus =
  | "matched_pending"
  | "no_shareable_yet"
  | "unavailable"
  | "forbidden"
  | "match_failed";

export type OwnedMatchResult = {
  ok: boolean;
  status: OwnedMatchStatus;
  message: string;
};

export async function runOwnedFootageMatch(options: {
  searchRequestId: string;
  userId: string;
}): Promise<OwnedMatchResult> {
  const supabase = await createClient();

  const { data: request, error } = await supabase
    .from("footage_search_requests")
    .select("id, surfer_id, consent_at, status, purpose, source")
    .eq("id", options.searchRequestId)
    .eq("surfer_id", options.userId)
    .maybeSingle();

  if (error || !request) {
    return {
      ok: false,
      status: "forbidden",
      message: "Search request not found.",
    };
  }

  if (
    request.purpose !== "media_discovery" ||
    request.source !== "self_reported" ||
    !request.consent_at
  ) {
    return {
      ok: false,
      status: "unavailable",
      message: "This request is not eligible for matching.",
    };
  }

  if (request.status === "cancelled") {
    return {
      ok: false,
      status: "unavailable",
      message: "This search was cancelled.",
    };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("matching_opt_in")
    .eq("id", options.userId)
    .maybeSingle();

  if (profileError || !profile?.matching_opt_in) {
    return {
      ok: false,
      status: "unavailable",
      message: "Matching consent is not active.",
    };
  }

  try {
    const match = await matchFootageSearchRequest({
      searchRequestId: options.searchRequestId,
    });

    if (
      !match.ok &&
      (match.reason === "request_not_matchable" ||
        match.reason === "request_tombstoned" ||
        match.reason === "matching_opt_out")
    ) {
      return {
        ok: true,
        status: "no_shareable_yet",
        message: "No shareable footage yet.",
      };
    }

    if (!match.ok) {
      return {
        ok: true,
        status: "no_shareable_yet",
        message: "No shareable footage yet.",
      };
    }

    if (match.inserted > 0 || match.already_present > 0) {
      return {
        ok: true,
        status: "matched_pending",
        message: "Awaiting photographer authorization.",
      };
    }

    return {
      ok: true,
      status: "no_shareable_yet",
      message: "No shareable footage yet.",
    };
  } catch {
    return {
      ok: false,
      status: "match_failed",
      message: "Search saved, but matching failed.",
    };
  }
}
