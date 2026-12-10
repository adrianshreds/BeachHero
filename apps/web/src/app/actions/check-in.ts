"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loginPath } from "@/lib/auth-links";
import { isCheckInBeach } from "@/lib/beach-geography";
import { currentAccount } from "@/lib/better-auth/viewer";
import { isActivity, parseCheckInHours } from "@/lib/check-in-hours";
import { isBeachId } from "@/lib/media/rules";
import type { MessageKey } from "@/lib/i18n/messages";
import { createClient } from "@/lib/db/server";

export type CheckInState = { error?: MessageKey };

const FAILED = "checkInFailed";

// Only the confirmed beach, activity and duration arrive here. No position is accepted.
// The duration is whole hours within the role's limit; the database checks the same limits again.
export async function checkInAction(_prev: CheckInState, formData: FormData): Promise<CheckInState> {
  const beach = formData.get("beach");
  const activity = formData.get("activity");
  // Every BeachHero beach takes check-ins (isCheckInBeach); the database refuses any other beach too.
  if (typeof beach !== "string" || !isBeachId(beach) || !isCheckInBeach(beach)) return { error: "beachFromList" };
  if (!isActivity(activity)) return { error: "chooseActivity" };
  const hours = parseCheckInHours(activity, formData.get("hours"));
  if (hours === null) return { error: "chooseDuration" };
  if (!await currentAccount()) redirect(loginPath(`/map?beach=${beach}`));

  const { error } = await (await createClient()).rpc("check_in_to_beach", { p_beach_id: beach, p_activity: activity, p_hours: hours });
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
