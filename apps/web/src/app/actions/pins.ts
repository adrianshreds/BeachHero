"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { loginPath } from "@/lib/auth-links";
import { currentAccount } from "@/lib/better-auth/viewer";
import { createClient } from "@/lib/db/server";
import { isUuid } from "@/lib/media/rules";

export type PinActionState = { message?: "pinLimit" | "pinUnavailable" | "pinFailed" };

const MESSAGES: Record<string, PinActionState["message"]> = { limit: "pinLimit", unavailable: "pinUnavailable" };

// The database decides who may pin what; this only passes the request on and refreshes the page.
export async function setPinAction(
  mediaId: string,
  back: string,
  _previous: PinActionState,
  formData: FormData,
): Promise<PinActionState> {
  if (!isUuid(mediaId) || !back.startsWith("/u/")) redirect("/");
  if (!(await currentAccount())) redirect(loginPath(back));
  const pinned = formData.get("pinned");
  if (pinned !== "true" && pinned !== "false") return { message: "pinFailed" };
  const db = await createClient();
  const { data, error } = await db.rpc("set_clip_pin", { p_media_id: mediaId, p_pinned: pinned === "true" });
  if (data === "inactive") redirect(loginPath(back));
  refresh();
  if (error || typeof data !== "string") return { message: "pinFailed" };
  return { message: MESSAGES[data] };
}
