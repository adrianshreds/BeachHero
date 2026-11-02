"use server";

import { revalidatePath } from "next/cache";
import {
  BeachTimeError,
  beachLocalDateAndTimesToUtc,
} from "@/lib/auth/beach-time";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

export type ModSessionActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
};

type ReviewDecision = "eligible" | "rejected" | "needs_review" | "corrected";

async function requireModerator() {
  return requireRolesOrRedirect(["moderator"], { nextPath: "/mod/sessions" });
}

function parseDecision(raw: string): ReviewDecision | null {
  if (
    raw === "eligible"
    || raw === "rejected"
    || raw === "needs_review"
    || raw === "corrected"
  ) {
    return raw;
  }
  return null;
}

function mapReviewError(error: { message?: string } | null): string {
  const message = error?.message ?? "";
  if (message.includes("only moderators")) {
    return "Only moderators can review SurfHero eligibility.";
  }
  if (message.includes("cannot review their own")) {
    return "You cannot review your own surf session. Another moderator must decide eligibility.";
  }
  if (message.includes("surfer denied") || message.includes("confirmation")) {
    return message;
  }
  if (message.includes("unusually long")) {
    return "Add review notes before approving an unusually long session.";
  }
  return message || "Could not apply eligibility decision.";
}

export async function reviewSurfSessionEligibilityAction(
  _prev: ModSessionActionResult | null,
  formData: FormData,
): Promise<ModSessionActionResult> {
  await requireModerator();
  const supabase = await createClient();

  const sessionId = String(formData.get("session_id") ?? "").trim();
  const decision = parseDecision(String(formData.get("decision") ?? "").trim());
  const reviewNotes = String(formData.get("review_notes") ?? "").trim();
  const startLocal = String(formData.get("start_local") ?? "").trim();
  const endLocal = String(formData.get("end_local") ?? "").trim();
  const localDate = String(formData.get("local_surf_date") ?? "").trim();
  const beachTimezone = String(formData.get("beach_timezone") ?? "").trim();

  if (!sessionId || !decision) {
    return { ok: false, message: "Session and decision are required." };
  }

  let startAt: string | null = null;
  let endAt: string | null = null;

  if (startLocal || endLocal) {
    if (!startLocal || !endLocal || !localDate || !beachTimezone) {
      return {
        ok: false,
        message: "Corrected times need beach-local date, start, end, and timezone.",
      };
    }
    try {
      const range = beachLocalDateAndTimesToUtc({
        localSurfDate: localDate,
        startTime: startLocal,
        endTime: endLocal,
        timeZone: beachTimezone,
      });
      startAt = range.startUtc.toISOString();
      endAt = range.endUtc.toISOString();
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof BeachTimeError
            ? error.message
            : "Invalid corrected beach-local times.",
      };
    }
  }

  const { data, error } = await supabase.rpc("review_surf_session_eligibility", {
    p_session_id: sessionId,
    p_decision: decision,
    p_review_notes: reviewNotes.length > 0 ? reviewNotes : null,
    p_start_at: startAt,
    p_end_at: endAt,
  });

  if (error || !data) {
    return { ok: false, message: mapReviewError(error) };
  }

  revalidatePath("/mod/sessions");
  revalidatePath(`/mod/sessions/${sessionId}`);
  revalidatePath("/app/sessions");
  revalidatePath(`/app/sessions/${sessionId}`);

  const label =
    decision === "eligible"
      ? "Marked eligible. Eligible minutes are frozen server-side for SurfHero."
      : decision === "rejected"
        ? "Rejected. Session will not contribute SurfHero hours."
        : decision === "corrected"
          ? "Times corrected. Eligibility is not awarded until separately approved."
          : "Returned to needs review.";

  return {
    ok: true,
    message: label,
    redirectTo: `/mod/sessions/${sessionId}`,
  };
}
