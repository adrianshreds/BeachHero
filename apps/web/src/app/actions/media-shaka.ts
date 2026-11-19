"use server";

import { createClient } from "@/lib/supabase/server";
import { isMediaUuid } from "@/lib/media/owner-media-status";
import {
  SHAKA_FAILED_MESSAGE,
  SHAKA_SIGN_IN_MESSAGE,
  isShakaMember,
  parseShakaIntent,
  parseShakaSummary,
  shakaErrorMessage,
  type ShakaActionState,
} from "@/lib/media/shaka-summary";

/**
 * Give or withdraw the caller's own shaka. Both directions are idempotent in
 * the database, so a retried request leaves the same result.
 */
export async function setMediaShakaAction(
  _prev: ShakaActionState,
  formData: FormData,
): Promise<ShakaActionState> {
  const mediaId = String(formData.get("media_id") ?? "").trim();
  const intent = parseShakaIntent(formData.get("intent"));
  if (!isMediaUuid(mediaId) || !intent) {
    return { ok: false, message: SHAKA_FAILED_MESSAGE, summary: null };
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!isShakaMember(user)) {
      return { ok: false, message: SHAKA_SIGN_IN_MESSAGE, summary: null };
    }

    const { data, error } = await supabase.rpc(
      intent === "give" ? "give_media_shaka" : "withdraw_media_shaka",
      { p_media_id: mediaId },
    );
    if (error) {
      return { ok: false, message: shakaErrorMessage(error.message), summary: null };
    }

    const summary = parseShakaSummary(data);
    if (!summary) {
      // Withdrawal succeeded but the item is no longer public.
      return {
        ok: intent === "withdraw",
        message: intent === "withdraw" ? "Shaka withdrawn." : SHAKA_FAILED_MESSAGE,
        summary: null,
      };
    }
    return {
      ok: true,
      message: intent === "give" ? "Shaka given." : "Shaka withdrawn.",
      summary,
    };
  } catch {
    return { ok: false, message: SHAKA_FAILED_MESSAGE, summary: null };
  }
}
