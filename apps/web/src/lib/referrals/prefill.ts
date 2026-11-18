import "server-only";

import { cookies } from "next/headers";
import {
  hashReferralToken,
  isPlausibleReferralToken,
} from "@/lib/referrals/token";
import { createAdminClient } from "@/lib/supabase/admin";

/** Opaque invite cookie: SHA-256 hex only. Never trust free-form provenance fields. */
export const INVITE_HASH_COOKIE = "bh_invite_hash";

export type InvitePrefill = {
  referralTokenId: string;
  tokenHash: string;
  beachId: string;
  beachSlug: string;
  beachName: string;
  /** Null when the beach row is unreadable; never defaulted to another zone. */
  beachTimezone: string | null;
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

function isSha256Hex(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

async function resolveRowByHash(
  tokenHash: string,
): Promise<ResolveRow | null> {
  if (!isSha256Hex(tokenHash)) return null;
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("resolve_referral_token", {
    p_token_hash: tokenHash,
  });
  if (error || !data) return null;
  const rows = (Array.isArray(data) ? data : [data]) as ResolveRow[];
  const row = rows[0];
  if (!row?.referral_token_id || !row.beach_id || !row.beach_slug) return null;
  return row;
}

async function toPrefill(
  tokenHash: string,
  row: ResolveRow,
): Promise<InvitePrefill> {
  const admin = createAdminClient();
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
    beachTimezone: beach?.timezone ?? null,
    surfDropId: row.surf_drop_id,
    prefillLocalDate: row.prefill_local_date,
    photographerDisplayName:
      row.photographer_display_name || "BeachHero photographer",
  };
}

/** Hash the raw invite path secret and resolve live (active / unexpired / unrevoked). */
export async function resolveInviteToken(
  rawToken: string,
): Promise<InvitePrefill | null> {
  const trimmed = rawToken.trim();
  if (!isPlausibleReferralToken(trimmed)) return null;
  const tokenHash = hashReferralToken(trimmed);
  const row = await resolveRowByHash(tokenHash);
  if (!row) return null;
  return toPrefill(tokenHash, row);
}

/** Route Handler / Server Action only — stores the hash, never signed provenance JSON. */
export async function persistInviteHash(tokenHash: string): Promise<void> {
  if (!isSha256Hex(tokenHash)) {
    throw new Error("Invalid invite hash");
  }
  const jar = await cookies();
  jar.set(INVITE_HASH_COOKIE, tokenHash, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24,
  });
}

/** Route Handler / Server Action only — never call from a Server Component render. */
export async function clearInvitePrefill(): Promise<void> {
  const jar = await cookies();
  jar.delete(INVITE_HASH_COOKIE);
  jar.delete("bh_invite_prefill");
}

/**
 * Strictly read-only. Re-resolves invite provenance from the hash cookie.
 * Invalid/revoked/expired cookies return null without mutating cookies
 * (cleanup belongs in a Route Handler or Server Action).
 */
export async function readLiveInvitePrefill(): Promise<InvitePrefill | null> {
  const jar = await cookies();
  const tokenHash = jar.get(INVITE_HASH_COOKIE)?.value?.trim() ?? "";
  if (!tokenHash || !isSha256Hex(tokenHash)) return null;

  const row = await resolveRowByHash(tokenHash);
  if (!row) return null;

  return toPrefill(tokenHash, row);
}

/** True when a cookie is present but fails live validation (stale / tampered). */
export async function hasStaleInviteHashCookie(): Promise<boolean> {
  const jar = await cookies();
  const tokenHash = jar.get(INVITE_HASH_COOKIE)?.value?.trim() ?? "";
  if (!tokenHash) return false;
  if (!isSha256Hex(tokenHash)) return true;
  const row = await resolveRowByHash(tokenHash);
  return row == null;
}

/** @deprecated Use readLiveInvitePrefill. */
export async function readInvitePrefill(): Promise<InvitePrefill | null> {
  return readLiveInvitePrefill();
}
