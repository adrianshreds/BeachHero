"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { hideMediaFlow, revokeHiddenMediaLinks } from "@/lib/media/hide";
import { isUuid } from "@/lib/media/rules";
import { createClient } from "@/lib/db/server";
import { mediaStore } from "@/lib/storage";

export async function hideMediaAction(formData: FormData): Promise<void> {
  const mediaId = String(formData.get("media_id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const back = String(formData.get("back") ?? "") === "media" ? `/media/${mediaId}` : "/mod";
  if (!isUuid(mediaId)) redirect("/mod");
  if (reason.length < 3) redirect(`${back}?mod=reason`);
  const supabase = await createClient();
  const outcome = await hideMediaFlow({ rpc: (fn, args) => supabase.rpc(fn, args), store: mediaStore() }, mediaId, reason);
  revalidatePath("/mod");
  redirect(`${back}?mod=${outcome.ok ? "hidden" : outcome.code}`);
}

// Finishes a hide whose link revocation did not complete: moves and confirms
// only, never hides anything (finish refuses media that is not hidden).
export async function retryRevokeLinksAction(formData: FormData): Promise<void> {
  const mediaId = String(formData.get("media_id") ?? "");
  if (!isUuid(mediaId)) redirect("/mod");
  const supabase = await createClient();
  const outcome = await revokeHiddenMediaLinks({ rpc: (fn, args) => supabase.rpc(fn, args), store: mediaStore() }, mediaId);
  revalidatePath("/mod");
  const query = new URLSearchParams({ mod: outcome.ok ? "revoked" : outcome.code });
  const before = formData.get("before");
  if (typeof before === "string" && before.length <= 80) query.set("before", before);
  redirect(`/mod?${query}`);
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
