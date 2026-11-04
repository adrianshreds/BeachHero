"use server";

import { revalidatePath } from "next/cache";
import { UUID_PATTERN } from "@/lib/claims";
import { createClient } from "@/lib/supabase/server";

type ClaimActionResult = { ok: boolean; message?: string; redirectTo?: string };
const ACTIONS = new Set(["approve", "reject", "revoke", "dispute", "resolve_approved", "resolve_rejected"]);
const METHODS = new Set(["recognized_details", "direct_confirmation"]);

function refreshClaims(id: string) {
  for (const path of ["/app/claims", "/studio/claims", "/mod/disputes"]) {
    revalidatePath(path);
    revalidatePath(`${path}/${id}`);
  }
  revalidatePath("/app/footage");
}

export async function requestIdentityClaimAction(
  _prev: ClaimActionResult | null, formData: FormData,
): Promise<ClaimActionResult> {
  const candidateId = String(formData.get("candidate_id") ?? "");
  const message = String(formData.get("surfer_message") ?? "").trim();
  if (!UUID_PATTERN.test(candidateId) || message.length > 1000) {
    return { ok: false, message: "Choose available footage and keep your message under 1,000 characters." };
  }
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Sign in required." };
  // The JWT-scoped RPC derives all participants/media from the owned candidate.
  const { data, error } = await supabase.rpc("request_identity_claim", {
    p_candidate_id: candidateId, p_surfer_message: message || null,
  });
  if (error || typeof data !== "string" || !UUID_PATTERN.test(data)) {
    return { ok: false, message: "Could not request this claim. Check that footage sharing is still active." };
  }
  refreshClaims(data);
  return { ok: true, redirectTo: `/app/claims/${data}` };
}

export async function transitionIdentityClaimAction(
  _prev: ClaimActionResult | null, formData: FormData,
): Promise<ClaimActionResult> {
  const id = String(formData.get("claim_id") ?? "");
  const action = String(formData.get("action") ?? "");
  const note = String(formData.get("note") ?? "").trim();
  const method = String(formData.get("verification_method") ?? "");
  if (!UUID_PATTERN.test(id) || !ACTIONS.has(action) || !note || note.length > 1000) {
    return { ok: false, message: "A valid claim, action, and note of up to 1,000 characters are required." };
  }
  const approving = action === "approve" || action === "resolve_approved";
  if (approving && (!METHODS.has(method) || formData.get("independent_verification") !== "on")) {
    return { ok: false, message: "Confirm independent verification and select how you verified this claim." };
  }
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, message: "Sign in required." };
  const { error } = await supabase.rpc("transition_identity_claim", {
    p_claim_id: id, p_action: action, p_note: note,
    p_verification_method: approving ? method : null,
  });
  if (error) return { ok: false, message: "Could not update this claim. Refresh to check its current status and your access." };
  refreshClaims(id);
  // A fixed allowlist controls navigation only; the RPC independently checks every role.
  const requestedReturn = String(formData.get("return_role") ?? "");
  const base = requestedReturn === "moderator" ? "/mod/disputes" : requestedReturn === "photographer" ? "/studio/claims" : "/app/claims";
  return { ok: true, message: "Claim updated.", redirectTo: `${base}/${id}` };
}
