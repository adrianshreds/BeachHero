"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loginPath } from "@/lib/auth-links";
import { currentAccount } from "@/lib/better-auth/viewer";
import { isBeachId } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

export type CheckInState = { error?: string };

const FAILED = "That did not save. Your count has not changed. Try again.";

// Only the confirmed beach and activity arrive here. No position is accepted.
export async function checkInAction(_prev: CheckInState, formData: FormData): Promise<CheckInState> {
  const beach = formData.get("beach");
  const activity = formData.get("activity");
  if (typeof beach !== "string" || !isBeachId(beach)) return { error: "Choose a beach from the list." };
  if (activity !== "surfing" && activity !== "filming") return { error: "Choose surfing or behind a camera." };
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
  if (error) return { error: "Could not check out. You are still counted. Try again." };
  revalidatePath("/map");
  return {};
}
