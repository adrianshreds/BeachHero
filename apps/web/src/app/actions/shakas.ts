"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { currentAccount } from "@/lib/better-auth/viewer";
import { loginPath } from "@/lib/auth-links";
import { isUuid } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

export type ShakaSummary = {
  shaka_count: number;
  viewer_has_shaka: boolean;
};

type ShakaActionState = { message?: string };

export async function setShakaAction(
  mediaId: string,
  _previous: ShakaActionState,
  formData: FormData,
): Promise<ShakaActionState> {
  if (!isUuid(mediaId)) redirect("/");
  const back = `/media/${mediaId}`;
  if (!(await currentAccount())) redirect(loginPath(back));
  const active = formData.get("active");
  if (active === "retry") {
    refresh();
    return {};
  }
  if (active !== "true" && active !== "false") {
    return { message: "Could not update your Shaka. Try again." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .rpc("set_capture_shaka", { p_media_id: mediaId, p_active: active === "true" })
    .maybeSingle<ShakaSummary>();
  if (!error && !data) redirect(back);
  // Read the current summary on the page, including when a write's outcome
  // is uncertain. A previous action result never wins over a refreshed read.
  refresh();
  return error ? { message: "Could not update your Shaka. Try again." } : {};
}
