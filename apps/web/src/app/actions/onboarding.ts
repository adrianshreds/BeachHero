"use server";

import { redirect } from "next/navigation";
import {
  BeachTimeError,
  beachLocalRangeToUtc,
} from "@/lib/auth/beach-time";
import { createClient } from "@/lib/supabase/server";

export type OnboardingResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
};

export async function createFindFootageDraftAction(
  _prev: OnboardingResult | null,
  formData: FormData,
): Promise<OnboardingResult> {
  const beachId = String(formData.get("beach_id") ?? "");
  const localDate = String(formData.get("local_surf_date") ?? "");
  const approxStart = String(formData.get("approx_start_at") ?? "");
  const approxEnd = String(formData.get("approx_end_at") ?? "");
  const consent = formData.get("consent") === "on";

  if (!beachId || !localDate || !approxStart || !approxEnd || !consent) {
    return {
      ok: false,
      message: "Beach, date, approximate times, and consent are required.",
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
    .select("id, timezone")
    .eq("id", beachId)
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

  const { error } = await supabase.from("footage_search_requests").insert({
    surfer_id: user.id,
    beach_id: beachId,
    source: "self_reported",
    purpose: "media_discovery",
    local_surf_date: localDate,
    approx_start_at: startUtc.toISOString(),
    approx_end_at: endUtc.toISOString(),
    consent_at: new Date().toISOString(),
    status: "submitted",
  });

  if (error) {
    return {
      ok: false,
      message:
        "Could not save your private search request. You can try again from Find footage later.",
    };
  }

  return { ok: true, redirectTo: "/app?findFootage=submitted" };
}

export async function skipFindFootageNow(): Promise<void> {
  redirect("/app");
}
