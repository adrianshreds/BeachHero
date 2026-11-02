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
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, message: "Sign in required." };
  }

  const { data: existing, error: existingError } = await supabase
    .from("moderation_reports")
    .select("id, status")
    .eq("id", reportId)
    .maybeSingle();

  if (existingError || !existing) {
    return { ok: false, message: "Report not found." };
  }

  const { error: updateError } = await supabase
    .from("moderation_reports")
    .update({ status })
    .eq("id", reportId);

  if (updateError) {
    return { ok: false, message: "Could not update report status." };
  }

  const { error: actionError } = await supabase.from("moderation_actions").insert({
    moderator_id: user.id,
    action_type: "report_triage",
    target_table: "moderation_reports",
    target_id: reportId,
    notes:
      notes ||
      `status ${existing.status} → ${status}`,
  });

  if (actionError) {
    return {
      ok: false,
      message: "Status updated, but audit action could not be recorded.",
    };
  }

  revalidatePath("/mod/reports");
  revalidatePath(`/mod/reports/${reportId}`);
  return { ok: true, message: "Report triage saved." };
}
