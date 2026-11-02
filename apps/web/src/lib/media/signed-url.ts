import "server-only";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

const SIGNED_URL_TTL_SECONDS = 90;

export type SignedMediaAccess =
  | {
      ok: true;
      url: string;
      expiresIn: number;
      mediaType: "photo" | "video";
      bucket: string;
    }
  | { ok: false; message: string };

/**
 * Mint a short-lived signed URL after verifying the caller may view the asset.
 * Both media-public and media-private are non-CDN-public buckets; always sign.
 */
export async function mintAuthorizedMediaUrl(
  mediaId: string,
): Promise<SignedMediaAccess> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const { data: media, error } = await supabase
      .from("media_assets")
      .select(
        "id, media_type, storage_bucket, storage_path, visibility, moderation_status, status, photographer_id",
      )
      .eq("id", mediaId)
      .maybeSingle();

    if (error || !media) {
      return { ok: false, message: "Media is not available." };
    }

    if (media.status !== "ready") {
      return { ok: false, message: "Media is not ready." };
    }
    if (
      media.moderation_status === "rejected" ||
      media.moderation_status === "removed" ||
      media.status === "removed"
    ) {
      return { ok: false, message: "Media has been removed." };
    }

    const isPublic =
      media.visibility === "public" &&
      media.moderation_status === "approved" &&
      media.storage_bucket === "media-public";

    const isOwner = Boolean(user && media.photographer_id === user.id);

    if (!isPublic && !isOwner) {
      if (!user) {
        return { ok: false, message: "Sign in required." };
      }
      const { data: candidate, error: candidateError } = await supabase
        .from("footage_candidates")
        .select("id, authorization_status")
        .eq("media_asset_id", mediaId)
        .eq("surfer_id", user.id)
        .eq("authorization_status", "visible_to_surfer")
        .maybeSingle();
      if (candidateError || !candidate) {
        return { ok: false, message: "Media is not available." };
      }
    }

    const admin = createAdminClient();
    const signed = await admin.storage
      .from(media.storage_bucket)
      .createSignedUrl(media.storage_path, SIGNED_URL_TTL_SECONDS);

    if (signed.error || !signed.data?.signedUrl) {
      return { ok: false, message: "Signed media URL could not be created." };
    }

    return {
      ok: true,
      url: signed.data.signedUrl,
      expiresIn: SIGNED_URL_TTL_SECONDS,
      mediaType: media.media_type === "video" ? "video" : "photo",
      bucket: media.storage_bucket,
    };
  } catch {
    return { ok: false, message: "Media access failed." };
  }
}

export { SIGNED_URL_TTL_SECONDS };
