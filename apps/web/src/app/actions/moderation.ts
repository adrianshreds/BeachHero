"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isUuid } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

export async function hideMediaAction(formData: FormData): Promise<void> {
  const mediaId = String(formData.get("media_id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const back = String(formData.get("back") ?? "") === "media" ? `/media/${mediaId}` : "/mod";
  if (!isUuid(mediaId)) redirect("/mod");
  if (reason.length < 3) redirect(`${back}?mod=reason`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("hide_media", { p_media_id: mediaId, p_reason: reason });
  if (error) redirect(`${back}?mod=${error.code === "42501" ? "forbidden" : "failed"}`);
  revalidatePath("/mod");
  redirect(`${back}?mod=hidden`);
}

export async function dismissReportAction(formData: FormData): Promise<void> {
  const reportId = String(formData.get("report_id") ?? "");
  if (!isUuid(reportId)) redirect("/mod");
  const supabase = await createClient();
  const { error } = await supabase.rpc("dismiss_report", { p_report_id: reportId });
  if (error) redirect(`/mod?mod=${error.code === "42501" ? "forbidden" : "failed"}`);
  revalidatePath("/mod");
  redirect("/mod?mod=dismissed");
}
