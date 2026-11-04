import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchUserRoles } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";

export type ClaimRole = "surfer" | "photographer" | "moderator";
export type ClaimStatus = "requested" | "approved" | "rejected" | "disputed" | "resolved";
export type Claim = {
  id: string;
  surfer_id: string;
  photographer_id: string;
  media_asset_id: string;
  candidate_id: string | null;
  status: ClaimStatus;
  surfer_message: string | null;
  photographer_note: string | null;
  verification_method: string | null;
  verified_by: string | null;
  verified_at: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  mediaTitle: string;
  mediaType: "photo" | "video";
  beachName: string;
  captureLocalDate: string | null;
};
export type ClaimEvent = {
  id: string;
  claim_id: string;
  actor_id: string | null;
  action: string;
  from_status: ClaimStatus | null;
  to_status: ClaimStatus;
  note: string | null;
  verification_method: string | null;
  created_at: string;
};

const CLAIM_SELECT = "id,surfer_id,photographer_id,media_asset_id,candidate_id,status,surfer_message,photographer_note,verification_method,verified_by,verified_at,decided_at,created_at,updated_at";
const EVENT_SELECT = "id,claim_id,actor_id,action,from_status,to_status,note,verification_method,created_at";
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function claimSession(role: ClaimRole) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const roles = await fetchUserRoles(supabase, user.id);
  if (!roles.includes(role)) return null;
  return { supabase, userId: user.id };
}

type ClaimRow = Omit<Claim, "mediaTitle" | "mediaType" | "beachName" | "captureLocalDate">;

async function decorateClaims(supabase: SupabaseClient, rows: ClaimRow[]): Promise<Claim[]> {
  // Media metadata remains session/RLS scoped; no privileged lookup for hidden media.
  const ids = [...new Set(rows.map((row) => row.media_asset_id))];
  const { data } = ids.length ? await supabase.from("media_assets")
    .select("id,media_type,capture_local_date,beaches(name)").in("id", ids) : { data: [] };
  return rows.map((row) => {
    const media = data?.find((item) => item.id === row.media_asset_id);
    const beach = media?.beaches as unknown as { name?: string } | null;
    return {
      ...row,
      mediaTitle: media ? (media.media_type === "video" ? "Video claim" : "Photo claim") : "Footage claim",
      mediaType: media?.media_type === "video" ? "video" : "photo",
      beachName: beach?.name ?? "",
      captureLocalDate: media?.capture_local_date ?? null,
    };
  });
}

export async function listClaims(role: ClaimRole): Promise<
  { ok: true; items: Claim[]; viewerId: string } | { ok: false; message: string }
> {
  const session = await claimSession(role);
  if (!session) return { ok: false, message: "Sign in with the required role to view claims." };
  let query = session.supabase.from("identity_claims").select(CLAIM_SELECT);
  if (role === "surfer") query = query.eq("surfer_id", session.userId);
  if (role === "photographer") query = query.eq("photographer_id", session.userId);
  if (role === "moderator") query = query.eq("status", "disputed");
  const { data, error } = await query.order("created_at", { ascending: false }).limit(100);
  if (error) return { ok: false, message: "Claims could not be loaded." };
  return { ok: true, items: await decorateClaims(session.supabase, data as ClaimRow[]), viewerId: session.userId };
}

export async function getClaim(id: string, role: ClaimRole): Promise<
  { ok: true; claim: Claim; events: ClaimEvent[]; viewerId: string; previewUrl: string | null } |
  { ok: false; message: string }
> {
  if (!UUID_PATTERN.test(id)) return { ok: false, message: "Claim not found." };
  const session = await claimSession(role);
  if (!session) return { ok: false, message: "Claim not found." };
  let query = session.supabase.from("identity_claims").select(CLAIM_SELECT).eq("id", id);
  if (role === "surfer") query = query.eq("surfer_id", session.userId);
  if (role === "photographer") query = query.eq("photographer_id", session.userId);
  const { data, error } = await query.maybeSingle();
  if (error || !data) return { ok: false, message: "Claim not found." };
  const [claim] = await decorateClaims(session.supabase, [data as ClaimRow]);
  const events = await session.supabase.from("identity_claim_events").select(EVENT_SELECT)
    .eq("claim_id", id).order("created_at", { ascending: true }).limit(100);
  if (events.error) return { ok: false, message: "Claim history could not be loaded." };
  const isParticipant = claim.surfer_id === session.userId || claim.photographer_id === session.userId;
  const previewAllowed = role === "photographer" || (role === "moderator" && !isParticipant && claim.status === "disputed");
  return { ok: true, claim, events: events.data as ClaimEvent[], viewerId: session.userId,
    previewUrl: previewAllowed ? `/api/claims/${id}/content` : null };
}
