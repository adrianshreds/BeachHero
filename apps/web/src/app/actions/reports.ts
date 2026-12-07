"use server";

import { redirect } from "next/navigation";
import { isReportReason, isUuid } from "@/lib/media/rules";
import { createClient } from "@/lib/db/server";
import { currentAccount } from "@/lib/better-auth/viewer";

export async function reportMediaAction(formData: FormData): Promise<void> {
  const mediaId = String(formData.get("media_id") ?? "");
  const reason = formData.get("reason");
  const detailsRaw = String(formData.get("details") ?? "").trim();
  if (!isUuid(mediaId)) redirect("/");
  const back = `/media/${mediaId}`;
  if (!isReportReason(reason)) redirect(`${back}?report=invalid`);

  const supabase = await createClient();
  const user = await currentAccount();
  if (!user) redirect(`/login?next=${encodeURIComponent(back)}`);

  const { error } = await supabase.query(
    "insert into public.reports (media_id, reason, details) values ($1, $2, $3)",
    [mediaId, reason, detailsRaw ? detailsRaw.slice(0, 500) : null]);
  // A duplicate means this viewer already reported it: same outcome for them.
  if (error && error.code !== "23505") redirect(`${back}?report=failed`);
  redirect(`${back}?report=sent`);
}
