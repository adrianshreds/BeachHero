"use server";

type ClaimActionResult = { ok: boolean; message?: string; redirectTo?: string };

// Retain signatures for stale forms, but never inspect input or acquire a session.
export async function requestIdentityClaimAction(
  _prev: ClaimActionResult | null, formData: FormData,
): Promise<ClaimActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Identity claims have been retired." };
}

export async function transitionIdentityClaimAction(
  _prev: ClaimActionResult | null, formData: FormData,
): Promise<ClaimActionResult> {
  void _prev;
  void formData;
  return { ok: false, message: "Identity claims have been retired." };
}
