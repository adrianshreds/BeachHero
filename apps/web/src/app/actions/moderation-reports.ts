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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HideMediaState = {
  ok: boolean;
  message: string | null;
};

/**
 * TES-3: moderator hide. One audited RPC removes the media from every public
 * surface (gallery, app content proxy), blocks owner republication and, when a
 * report id is given, resolves that report in the same transaction. Retrying on
 * hidden media changes nothing.
 */
export async function hideReportedMediaAction(
  _prev: HideMediaState,
  formData: FormData,
): Promise<HideMediaState> {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });

  const mediaId = String(formData.get("media_id") ?? "").trim();
  const reportId = String(formData.get("report_id") ?? "").trim();
  const notes = String(formData.get("notes") ?? "").trim();

  if (!UUID_RE.test(mediaId) || (reportId && !UUID_RE.test(reportId))) {
    return { ok: false, message: "This media or report could not be identified." };
  }
  if (!notes) {
    return { ok: false, message: "Describe the policy violation before hiding." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("moderator_hide_media", {
    p_media_id: mediaId,
    p_report_id: reportId || null,
    p_notes: notes,
  });

  if (error) {
    const msg = error.message ?? "";
    if (/moderator role required|authentication required/i.test(msg)) {
      return { ok: false, message: "Moderator access required." };
    }
    if (/not found/i.test(msg)) {
      return { ok: false, message: "Media or report not found." };
    }
    return { ok: false, message: "Hide failed. Nothing was changed." };
  }

  revalidatePath("/mod/reports");
  if (reportId) revalidatePath(`/mod/reports/${reportId}`);
  const outcome = (data as { outcome?: string } | null)?.outcome;
  return {
    ok: true,
    message:
      outcome === "already_hidden"
        ? "This media was already hidden. Nothing changed."
        : "Media hidden from the public gallery with an audit entry.",
  };
}
