"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  BeachTimeError,
  beachLocalRangeToUtc,
} from "@/lib/auth/beach-time";
import { runOwnedFootageMatch } from "@/lib/media/run-owned-match";
import {
  clearInvitePrefill,
  readLiveInvitePrefill,
} from "@/lib/referrals/prefill";
import { createClient } from "@/lib/supabase/server";

export type OnboardingResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
};

function requireConsent(formData: FormData): boolean {
  const raw = formData.get("consent");
  return raw === "on" || raw === "true" || raw === "1";
}

export async function createFindFootageDraftAction(
  _prev: OnboardingResult | null,
  formData: FormData,
): Promise<OnboardingResult> {
  const beachId = String(formData.get("beach_id") ?? "");
  const localDate = String(formData.get("local_surf_date") ?? "");
  const approxStart = String(formData.get("approx_start_at") ?? "");
  const approxEnd = String(formData.get("approx_end_at") ?? "");
  const consent = requireConsent(formData);

  if (!beachId || !localDate || !approxStart || !approxEnd || !consent) {
    return {
      ok: false,
      message: "Beach, date, times, and consent are required.",
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, message: "Sign in required." };
  }

  const { data: beach, error: beachError } = await supabase
    .from("beaches")
    .select("id, timezone, slug, name")
    .eq("id", beachId)
    .eq("is_public", true)
    .maybeSingle();

  if (beachError || !beach?.timezone) {
    return { ok: false, message: "Select a valid beach." };
  }

  let startUtc: Date;
  let endUtc: Date;
  try {
    ({ startUtc, endUtc } = beachLocalRangeToUtc({
      approxStartLocal: approxStart,
      approxEndLocal: approxEnd,
      localSurfDate: localDate,
      timeZone: beach.timezone,
    }));
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof BeachTimeError
          ? error.message
          : error instanceof Error
            ? error.message
            : "Could not interpret beach-local times.",
    };
  }

  const { data: existing } = await supabase
    .from("footage_search_requests")
    .select("id, status")
    .eq("surfer_id", user.id)
    .eq("beach_id", beachId)
    .eq("local_surf_date", localDate)
    .eq("purpose", "media_discovery")
    .neq("status", "cancelled")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existing?.id && formData.get("force_new") !== "on") {
    return {
      ok: true,
      message: "Opening your existing search for that beach and day.",
      redirectTo: `/onboarding/find-footage/results?requestId=${existing.id}&status=already_searching`,
    };
  }

  // Live re-resolve invite hash; never trust stale cookie fields.
  const invite = await readLiveInvitePrefill();
  const referralTokenId =
    invite && invite.beachId === beachId ? invite.referralTokenId : null;

  // Insert first so a failed create leaves matching_opt_in unchanged.
  const { data: inserted, error } = await supabase
    .from("footage_search_requests")
    .insert({
      surfer_id: user.id,
      beach_id: beachId,
      source: "self_reported",
      purpose: "media_discovery",
      local_surf_date: localDate,
      approx_start_at: startUtc.toISOString(),
      approx_end_at: endUtc.toISOString(),
      consent_at: new Date().toISOString(),
      status: "submitted",
      referral_token_id: referralTokenId,
    })
    .select("id")
    .single();

  if (error || !inserted?.id) {
    return {
      ok: false,
      message: "Could not save your search. Check times and try again.",
    };
  }

  // Consent for matching is granted only after the owned request exists.
  const { error: optInError } = await supabase
    .from("profiles")
    .update({ matching_opt_in: true })
    .eq("id", user.id);
  if (optInError) {
    return {
      ok: false,
      message: "Search saved, but matching consent could not be enabled.",
      redirectTo: `/onboarding/find-footage/results?requestId=${inserted.id}&status=match_failed`,
    };
  }

  const match = await runOwnedFootageMatch({
    searchRequestId: inserted.id,
    userId: user.id,
  });

  // Cookie cleanup is allowed here (Server Action).
  await clearInvitePrefill();
  revalidatePath("/app/footage");
  revalidatePath("/onboarding/find-footage/results");

  const statusParam = encodeURIComponent(match.status);
  return {
    ok: true,
    message: match.message,
    redirectTo: `/onboarding/find-footage/results?requestId=${inserted.id}&status=${statusParam}`,
  };
}

export async function cancelFindFootageAction(
  _prev: OnboardingResult | null,
  formData: FormData,
): Promise<OnboardingResult> {
  const requestId = String(formData.get("request_id") ?? "");
  if (!requestId) {
    return { ok: false, message: "Missing search request." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, message: "Sign in required." };
  }

  // Verify ownership before any mutation. No profile-wide opt-out here.
  const { data: owned, error: ownedError } = await supabase
    .from("footage_search_requests")
    .select("id, status")
    .eq("id", requestId)
    .eq("surfer_id", user.id)
    .maybeSingle();

  if (ownedError || !owned) {
    return { ok: false, message: "Search not found." };
  }

  if (owned.status === "cancelled") {
    return {
      ok: true,
      message: "Search already cancelled.",
      redirectTo: `/onboarding/find-footage/results?requestId=${requestId}&status=cancelled`,
    };
  }

  const { data: updated, error } = await supabase
    .from("footage_search_requests")
    .update({ status: "cancelled" })
    .eq("id", requestId)
    .eq("surfer_id", user.id)
    .neq("status", "cancelled")
    .select("id")
    .maybeSingle();

  if (error || !updated) {
    return { ok: false, message: "Could not cancel that search." };
  }

  revalidatePath("/app/footage");
  return {
    ok: true,
    message: "Search cancelled.",
    redirectTo: `/onboarding/find-footage/results?requestId=${requestId}&status=cancelled`,
  };
}

export async function skipFindFootageNow(): Promise<void> {
  await clearInvitePrefill();
  // HERO-45: "Not now" goes to approved public beach/date browsing. /app is
  // legacy private discovery (surfer role) and is deliberately not granted.
  redirect("/beaches");
}
