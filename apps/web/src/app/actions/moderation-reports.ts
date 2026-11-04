"use server";

import { revalidatePath } from "next/cache";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

const ALLOWED_STATUS = new Set([
  "open",
  "in_review",
  "resolved",
  "dismissed",
]);

export type ReportTriageState = {
  ok: boolean;
  message: string | null;
};

export async function triageModerationReportAction(
  _prev: ReportTriageState,
  formData: FormData,
): Promise<ReportTriageState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });

  const reportId = String(formData.get("report_id") ?? "").trim();
  const status = String(formData.get("status") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();

  if (!reportId || !ALLOWED_STATUS.has(status)) {
    return { ok: false, message: "Choose a valid triage status." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("triage_moderation_report", {
    p_report_id: reportId,
    p_status: status,
    p_notes: notes || null,
  });

  if (error) {
    const msg = error.message ?? "";
    if (/already has status/i.test(msg)) {
      return { ok: false, message: "Report is already in that status." };
    }
    if (/moderator role required|authentication required/i.test(msg)) {
      return { ok: false, message: "Moderator access required." };
    }
    if (/not found/i.test(msg)) {
      return { ok: false, message: "Report not found." };
    }
    return {
      ok: false,
      message:
        "Triage failed. Status was not changed without a durable audit entry.",
    };
  }

  revalidatePath("/mod/reports");
  revalidatePath(`/mod/reports/${reportId}`);
  return {
    ok: true,
    message:
      "Report triage saved with audit log. This does not take down media by itself.",
  };
}

export type MediaTakedownState = {
  ok: boolean;
  message: string | null;
};

export async function takeDownMediaAction(
  _prev: MediaTakedownState,
  formData: FormData,
): Promise<MediaTakedownState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });

  const mediaId = String(formData.get("media_id") ?? "").trim();
  const reportId = String(formData.get("report_id") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();

  if (!mediaId || !reason) {
    return { ok: false, message: "Media id and reason are required." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("take_down_media_asset", {
    p_media_id: mediaId,
    p_reason: reason,
    p_report_id: reportId || null,
  });

  if (error) {
    const msg = error.message ?? "";
    if (/cannot take down their own media/i.test(msg)) {
      return {
        ok: false,
        message: "You cannot take down media you uploaded. Another moderator must act.",
      };
    }
    if (/already taken down|active takedown/i.test(msg)) {
      return { ok: false, message: "Media is already taken down." };
    }
    if (/moderator role required|authentication required/i.test(msg)) {
      return { ok: false, message: "Moderator access required." };
    }
    if (/not found/i.test(msg)) {
      return { ok: false, message: "Media or report not found." };
    }
    return { ok: false, message: "Takedown failed. No incomplete audit was kept." };
  }

  if (reportId) {
    revalidatePath(`/mod/reports/${reportId}`);
  }
  revalidatePath("/mod/reports");
  return {
    ok: true,
    message:
      "Media taken down. Access is blocked immediately. Storage bytes are retained for the provisional 30-day appeal window, then eligible for purge.",
  };
}

export async function reinstateMediaAction(
  _prev: MediaTakedownState,
  formData: FormData,
): Promise<MediaTakedownState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });

  const mediaId = String(formData.get("media_id") ?? "").trim();
  const reportId = String(formData.get("report_id") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();

  if (!mediaId) {
    return { ok: false, message: "Media id is required." };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("reinstate_media_asset", {
    p_media_id: mediaId,
    p_notes: notes || null,
  });

  if (error) {
    const msg = error.message ?? "";
    if (/cannot reinstate their own media/i.test(msg)) {
      return {
        ok: false,
        message: "You cannot reinstate media you uploaded. Another moderator must act.",
      };
    }
    if (/window has expired|after purge|no active takedown/i.test(msg)) {
      return {
        ok: false,
        message: "Reinstatement is not available (window expired, purged, or no active takedown).",
      };
    }
    if (/moderator role required|authentication required/i.test(msg)) {
      return { ok: false, message: "Moderator access required." };
    }
    return { ok: false, message: "Reinstate failed." };
  }

  if (reportId) {
    revalidatePath(`/mod/reports/${reportId}`);
  }
  revalidatePath("/mod/reports");
  return {
    ok: true,
    message:
      "Media reinstated within the provisional appeal window. Normal visibility and moderation rules still apply.",
  };
}
