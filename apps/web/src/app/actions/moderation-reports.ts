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
