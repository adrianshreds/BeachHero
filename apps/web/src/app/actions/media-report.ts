"use server";

import { mapAbuseOrAdultError } from "@/lib/auth/abuse-errors";
import { createClient } from "@/lib/supabase/server";

export type MediaReportState = {
  ok: boolean;
  message: string | null;
};

export async function submitMediaReportAction(
  _prev: MediaReportState,
  formData: FormData,
): Promise<MediaReportState> {
  const mediaId = String(formData.get("media_id") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  const details = String(formData.get("details") ?? "").trim();

  if (!mediaId || !reason) {
    return { ok: false, message: "Choose a reason before submitting." };
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return {
        ok: false,
        message: "Sign in to report media.",
      };
    }

    const { error } = await supabase.rpc("submit_media_report", {
      p_media_id: mediaId,
      p_reason: reason,
      p_details: details || null,
    });

    if (error) {
      return {
        ok: false,
        message: mapAbuseOrAdultError(
          error.message,
          error.message.includes("authentication")
            ? "Sign in to report media."
            : "Report could not be submitted. The media may no longer be available.",
        ),
      };
    }

    return { ok: true, message: "Report submitted. Moderators will review it." };
  } catch {
    return { ok: false, message: "Report could not be submitted." };
  }
}
