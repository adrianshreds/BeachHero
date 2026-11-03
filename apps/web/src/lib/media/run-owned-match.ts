import "server-only";

/**
 * Trusted HERO-24 → HERO-16 matching bridge.
 *
 * Authenticated callers never hit match_footage_search_request directly.
 * This boundary re-checks ownership + consent with the user session, then
 * invokes the service-role helper. Response is status-only (no counts/IDs
 * that would leak other surfers or Storage paths).
 */

import { matchFootageSearchRequest } from "@/lib/media/match-footage";
import { createClient } from "@/lib/supabase/server";

export type OwnedMatchStatus =
  | "matched_pending"
  | "no_shareable_yet"
  | "already_searching"
  | "unavailable"
  | "forbidden";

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

  // Ensure live matching opt-in before the privileged matcher runs.
  const { error: optInError } = await supabase
    .from("profiles")
    .update({ matching_opt_in: true })
    .eq("id", options.userId);
  if (optInError) {
    return {
      ok: false,
      status: "unavailable",
      message: "Could not enable matching preference.",
    };
  }

  try {
    const match = await matchFootageSearchRequest({
      searchRequestId: options.searchRequestId,
    });

    if (
      !match.ok &&
      (match.reason === "request_not_matchable" ||
        match.reason === "matching_opt_out")
    ) {
      return {
        ok: true,
        status: "no_shareable_yet",
        message:
          "We have not found shareable footage yet. You can revisit Your Footage later.",
      };
    }

    if (!match.ok) {
      return {
        ok: true,
        status: "no_shareable_yet",
        message:
          "Search saved. No shareable private candidates are ready right now.",
      };
    }

    if (match.inserted > 0 || match.already_present > 0) {
      return {
        ok: true,
        status: "matched_pending",
        message:
          "Possible captures are awaiting photographer authorization. Private previews stay locked until they share.",
      };
    }

    return {
      ok: true,
      status: "no_shareable_yet",
      message:
        "We have not found shareable footage yet. Public gallery results may still appear below.",
    };
  } catch {
    return {
      ok: true,
      status: "already_searching",
      message:
        "Your private search is saved. Matching will retry safely; check Your Footage soon.",
    };
  }
}
