"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loginPath } from "@/lib/auth-links";
import { currentAccount } from "@/lib/better-auth/viewer";
import { isBeachId } from "@/lib/media/rules";
import type { MessageKey } from "@/lib/i18n/messages";
import { createClient } from "@/lib/supabase/server";

export type CheckInState = { error?: MessageKey };

const FAILED = "checkInFailed";

// Only the confirmed beach and activity arrive here. No position is accepted.
export async function checkInAction(_prev: CheckInState, formData: FormData): Promise<CheckInState> {
  const beach = formData.get("beach");
  const activity = formData.get("activity");
  if (typeof beach !== "string" || !isBeachId(beach)) return { error: "beachFromList" };
  if (activity !== "surfing" && activity !== "filming") return { error: "chooseActivity" };
  if (!await currentAccount()) redirect(loginPath(`/map?beach=${beach}`));

  const { error } = await (await createClient()).rpc("check_in_to_beach", { p_beach_id: beach, p_activity: activity });
  if (error) return { error: FAILED };
  revalidatePath("/map");
  return {};
}

export async function checkOutAction(_prev: CheckInState, formData: FormData): Promise<CheckInState> {
  const beach = formData.get("beach");
  if (!await currentAccount()) {
    redirect(loginPath(typeof beach === "string" && isBeachId(beach) ? `/map?beach=${beach}` : "/map"));
  }
  const { error } = await (await createClient()).rpc("check_out_of_beach");
  if (error) return { error: "checkOutFailed" };
  revalidatePath("/map");
  return {};
}
