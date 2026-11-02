import "server-only";

/**
 * Media delivery / revocation model (HERO-15):
 *
 * - Clients never receive Storage bucket/path or reusable Storage signed URLs.
 * - Bytes are streamed through app routes that re-check authorization every request.
 * - Public gallery eligibility is re-checked on each `/api/media/[id]/content` hit.
 * - Private previews use `/api/footage/[candidateId]/content` and require
 *   authorization_status = visible_to_surfer on every request (withdrawal is immediate).
 * - Moderator takedown / unpublish of public media deletes the media-public object so
 *   any previously minted Storage signed URL fails at Storage.
 */

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export type MediaDelivery =
  | {
      ok: true;
      bytes: ArrayBuffer;
      contentType: string;
      mediaType: "photo" | "video";
    }
  | { ok: false; status: number; message: string };

function asMediaType(value: string | null | undefined): "photo" | "video" {
  return value === "video" ? "video" : "photo";
}

async function downloadObject(
  bucket: string,
  path: string,
  contentType: string | null | undefined,
  mediaType: "photo" | "video",
): Promise<MediaDelivery> {
  const admin = createAdminClient();
  const downloaded = await admin.storage.from(bucket).download(path);
  if (downloaded.error || !downloaded.data) {
    return { ok: false, status: 404, message: "Media object missing." };
  }
  const bytes = await downloaded.data.arrayBuffer();
  return {
    ok: true,
    bytes,
    contentType:
      contentType && contentType.length > 0
        ? contentType
        : mediaType === "video"
          ? "video/mp4"
          : "image/jpeg",
    mediaType,
  };
}

/** Public gallery bytes — re-validates approved public eligibility each call. */
export async function loadPublicGalleryContent(
  mediaId: string,
): Promise<MediaDelivery> {
  try {
    const supabase = await createClient();
    // Anonymous visitors can confirm membership via the public projection.
    const { data: listed, error: listedError } = await supabase
      .from("media_public_gallery")
      .select("id, media_type")
      .eq("id", mediaId)
      .maybeSingle();
    if (listedError || !listed) {
      return { ok: false, status: 404, message: "Media is not publicly available." };
    }

    // Path lookup is server-only via service role after the public eligibility check.
    const admin = createAdminClient();
    const { data: asset, error: assetError } = await admin
      .from("media_assets")
      .select("storage_bucket, storage_path, content_type, visibility, moderation_status, status")
      .eq("id", mediaId)
      .maybeSingle();
    if (
      assetError ||
      !asset ||
      asset.visibility !== "public" ||
      asset.moderation_status !== "approved" ||
      asset.status !== "ready" ||
      asset.storage_bucket !== "media-public"
    ) {
      return { ok: false, status: 404, message: "Media is not publicly available." };
    }

    return downloadObject(
      asset.storage_bucket,
      asset.storage_path,
      asset.content_type,
      asMediaType(listed.media_type),
    );
  } catch {
    return { ok: false, status: 500, message: "Media delivery failed." };
  }
}

/**
 * Private footage preview — re-validates visible_to_surfer for the caller.
 * Withdrawal / removal yields empty RPC result → 404 on subsequent requests.
 */
export async function loadFootagePreviewContent(
  candidateId: string,
): Promise<MediaDelivery> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return { ok: false, status: 401, message: "Sign in required." };
    }

    const resolved = await supabase.rpc("resolve_footage_preview_media", {
      p_candidate_id: candidateId,
    });
    if (resolved.error || !resolved.data?.[0]) {
      return { ok: false, status: 404, message: "Preview is not available." };
    }
    const row = resolved.data[0] as {
      storage_bucket: string;
      storage_path: string;
      media_type: string;
      content_type: string | null;
    };
    return downloadObject(
      row.storage_bucket,
      row.storage_path,
      row.content_type,
      asMediaType(row.media_type),
    );
  } catch {
    return { ok: false, status: 500, message: "Media delivery failed." };
  }
}

export function mediaContentUrl(mediaId: string): string {
  return `/api/media/${mediaId}/content`;
}

export function footageContentUrl(candidateId: string): string {
  return `/api/footage/${candidateId}/content`;
}
