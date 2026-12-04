"use server";

import { redirect } from "next/navigation";
import { currentAccount } from "@/lib/better-auth/viewer";
import { loginPath } from "@/lib/auth-links";
import { isUuid } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

export type ShakaSummary = {
  shaka_count: number;
  viewer_has_shaka: boolean;
};

export type ShakaActionState = {
  summary: ShakaSummary | null;
  message?: string;
};

export async function setShakaAction(
  mediaId: string,
  previous: ShakaActionState,
  formData: FormData,
): Promise<ShakaActionState> {
  if (!isUuid(mediaId)) redirect("/");
  const back = `/media/${mediaId}`;
  if (!(await currentAccount())) redirect(loginPath(back));
  const active = formData.get("active");
  if (active !== "true" && active !== "false") {
    return { ...previous, message: "Could not update your Shaka. Try again." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .rpc("set_capture_shaka", { p_media_id: mediaId, p_active: active === "true" })
    .maybeSingle<ShakaSummary>();
  if (error) return { ...previous, message: "Could not update your Shaka. Try again." };
  if (!data) redirect(back);
  return { summary: data };
}
