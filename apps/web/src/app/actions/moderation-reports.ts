"use server";

import { revalidatePath } from "next/cache";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import {
  finishMediaReinstatement,
  loadRetentionPathsForEvent,
  quarantineRetentionEvent,
} from "@/lib/media/quarantine";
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
  const { data: receipt, error } = await supabase.rpc("take_down_media_asset", {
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

  // Status already blocks access. Quarantine via Storage API invalidates
  // outstanding path-bound signed URLs; failures stay pending for ops reconcile.
  const eventId =
    receipt && typeof receipt === "object" && "event_id" in receipt
      ? String((receipt as { event_id: string }).event_id)
      : null;
  let quarantineNote =
    "Storage bytes are quarantined for the provisional 30-day appeal window, then eligible for purge.";
  if (eventId) {
    const paths = await loadRetentionPathsForEvent(eventId);
    if (paths) {
      const quarantined = await quarantineRetentionEvent(
        eventId,
        paths.sourceBucket,
        paths.sourcePath,
        paths.quarantineBucket,
        paths.quarantinePath,
      );
      if (!quarantined.ok) {
        quarantineNote =
          "Access is blocked. Storage quarantine is pending and will be retried by ops reconcile.";
      }
    }
  }

  if (reportId) {
    revalidatePath(`/mod/reports/${reportId}`);
  }
  revalidatePath("/mod/reports");
  return {
    ok: true,
    message: `Media taken down. Access is blocked immediately. ${quarantineNote}`,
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

  // Authorize first (begin RPC). No Storage operation happens if begin fails.
  const supabase = await createClient();
  const { data: beginReceipt, error } = await supabase.rpc(
    "begin_media_reinstatement",
    {
      p_media_id: mediaId,
      p_notes: notes || null,
    },
  );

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

  const eventId =
    beginReceipt && typeof beginReceipt === "object" && "event_id" in beginReceipt
      ? String((beginReceipt as { event_id: string }).event_id)
      : null;
  if (!eventId) {
    return { ok: false, message: "Reinstate authorization did not return an event id." };
  }

  // Idempotent Storage restore → complete. Failures leave reinstate_status=restoring.
  const finished = await finishMediaReinstatement(eventId);
  if (!finished.ok) {
    return {
      ok: false,
      message: `Reinstatement authorized and left restoring; Storage restore/complete will be retried by ops reconcile (${finished.error}).`,
    };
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
