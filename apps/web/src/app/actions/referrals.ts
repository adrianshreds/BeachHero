"use server";

import { revalidatePath } from "next/cache";
import {
  generateReferralToken,
  hashReferralToken,
} from "@/lib/referrals/token";
import { createClient } from "@/lib/supabase/server";

export type ReferralActionResult = {
  ok: boolean;
  message?: string;
  /** Raw token shown once for QR / copy — never re-fetched from DB. */
  rawToken?: string;
  invitePath?: string;
  redirectTo?: string;
};

export async function createDropReferralAction(
  _prev: ReferralActionResult | null,
  formData: FormData,
): Promise<ReferralActionResult> {
  const dropId = String(formData.get("drop_id") ?? "");
  const expiresDays = Number(formData.get("expires_days") ?? "14");
  const days = Number.isFinite(expiresDays)
    ? Math.min(Math.max(Math.trunc(expiresDays), 1), 90)
    : 14;

  if (!dropId) {
    return { ok: false, message: "Surf Drop is required." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, message: "Sign in required." };
  }

  const { data: drop, error: dropError } = await supabase
    .from("surf_drops")
    .select("id, photographer_id, beach_id, capture_local_date, title")
    .eq("id", dropId)
    .eq("photographer_id", user.id)
    .maybeSingle();

  if (dropError || !drop) {
    return { ok: false, message: "Surf Drop not found." };
  }

  const rawToken = generateReferralToken();
  const tokenHash = hashReferralToken(rawToken);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  const { error } = await supabase.from("referral_tokens").insert({
    token_hash: tokenHash,
    photographer_id: user.id,
    beach_id: drop.beach_id,
    surf_drop_id: drop.id,
    prefill_local_date: drop.capture_local_date,
    status: "active",
    expires_at: expiresAt.toISOString(),
  });

  if (error) {
    return {
      ok: false,
      message: "Could not create a referral link. Try again.",
    };
  }

  revalidatePath(`/studio/drops/${dropId}/share`);
  return {
    ok: true,
    message: "Referral link created. Copy it now — the secret is shown once.",
    rawToken,
    invitePath: `/invite/${rawToken}`,
  };
}

export async function revokeDropReferralAction(
  _prev: ReferralActionResult | null,
  formData: FormData,
): Promise<ReferralActionResult> {
  const tokenId = String(formData.get("token_id") ?? "");
  const dropId = String(formData.get("drop_id") ?? "");
  if (!tokenId) {
    return { ok: false, message: "Missing referral." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, message: "Sign in required." };
  }

  const { error } = await supabase
    .from("referral_tokens")
    .update({
      status: "revoked",
      revoked_at: new Date().toISOString(),
    })
    .eq("id", tokenId)
    .eq("photographer_id", user.id);

  if (error) {
    return { ok: false, message: "Could not revoke that referral." };
  }

  if (dropId) {
    revalidatePath(`/studio/drops/${dropId}/share`);
  }
  return { ok: true, message: "Referral revoked." };
}
