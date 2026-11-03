import "server-only";

import { cookies } from "next/headers";
import {
  hashReferralToken,
  isPlausibleReferralToken,
} from "@/lib/referrals/token";
import { createAdminClient } from "@/lib/supabase/admin";

export const INVITE_PREFILL_COOKIE = "bh_invite_prefill";

export type InvitePrefill = {
  referralTokenId: string;
  tokenHash: string;
  beachId: string;
  beachSlug: string;
  beachName: string;
  beachTimezone: string;
  surfDropId: string | null;
  prefillLocalDate: string | null;
  photographerDisplayName: string;
};

type ResolveRow = {
  referral_token_id: string;
  beach_id: string;
  beach_slug: string;
  surf_drop_id: string | null;
  prefill_local_date: string | null;
  photographer_id: string;
  photographer_display_name: string;
};

/**
 * Server-only invite resolve. Hashes the raw path token and calls the
 * hash-only RPC with the service role. Never logs the raw token.
 */
export async function resolveInviteToken(
  rawToken: string,
): Promise<InvitePrefill | null> {
  const trimmed = rawToken.trim();
  if (!isPlausibleReferralToken(trimmed)) {
    return null;
  }

  const tokenHash = hashReferralToken(trimmed);
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("resolve_referral_token", {
    p_token_hash: tokenHash,
  });

  if (error || !data) {
    return null;
  }

  const rows = (Array.isArray(data) ? data : [data]) as ResolveRow[];
  const row = rows[0];
  if (!row?.referral_token_id || !row.beach_id || !row.beach_slug) {
    return null;
  }

  const { data: beach } = await admin
    .from("beaches")
    .select("name, timezone")
    .eq("id", row.beach_id)
    .maybeSingle();

  return {
    referralTokenId: row.referral_token_id,
    tokenHash,
    beachId: row.beach_id,
    beachSlug: row.beach_slug,
    beachName: beach?.name ?? row.beach_slug,
    beachTimezone: beach?.timezone ?? "America/Los_Angeles",
    surfDropId: row.surf_drop_id,
    prefillLocalDate: row.prefill_local_date,
    photographerDisplayName:
      row.photographer_display_name || "BeachHero photographer",
  };
}

export async function persistInvitePrefill(
  prefill: InvitePrefill,
): Promise<void> {
  const jar = await cookies();
  jar.set(INVITE_PREFILL_COOKIE, JSON.stringify(prefill), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24, // 24h — enough for OTP round-trip
  });
}

export async function readInvitePrefill(): Promise<InvitePrefill | null> {
  const jar = await cookies();
  const raw = jar.get(INVITE_PREFILL_COOKIE)?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as InvitePrefill;
    if (
      !parsed.referralTokenId ||
      !parsed.beachId ||
      !parsed.beachSlug ||
      !parsed.tokenHash
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function clearInvitePrefill(): Promise<void> {
  const jar = await cookies();
  jar.delete(INVITE_PREFILL_COOKIE);
}
