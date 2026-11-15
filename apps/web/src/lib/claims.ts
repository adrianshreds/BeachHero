import "server-only";

// Compatibility types and generic validator remain while stale callers are removed.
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

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listClaims(role: ClaimRole): Promise<
  { ok: true; items: Claim[]; viewerId: string } | { ok: false; message: string }
> {
  void role;
  return { ok: false, message: "Identity claims have been retired." };
}

export async function getClaim(id: string, role: ClaimRole): Promise<
  { ok: true; claim: Claim; events: ClaimEvent[]; viewerId: string; previewUrl: string | null } |
  { ok: false; message: string }
> {
  void id;
  void role;
  return { ok: false, message: "Identity claims have been retired." };
}
