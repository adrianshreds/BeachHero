import "server-only";

/**
 * Media delivery / revocation model (HERO-15 + HERO-19):
 *
 * - Clients never receive Storage bucket/path or reusable Storage signed URLs.
 * - Path resolvers (resolve_*_storage / resolve_footage_preview_media) are
 *   service_role-only and are not used from browser sessions.
 * - Bytes stream through app routes that re-check authorization every request.
 * - Public gallery eligibility is re-checked on each `/api/media/[id]/content` hit;
 *   Storage paths are loaded via the service role only after that check.
 * - Private previews use `/api/footage/[candidateId]/content`. The route verifies
 *   the signed-in caller via footage_inbox (owner + preview_available), then
 *   independently re-checks candidate ownership / visible_to_surfer / media
 *   readiness with the service role before reading Storage bytes.
 * - Audited `take_down_media_asset` / `withdraw_own_media_asset` set
 *   moderation_status=removed and/or status=removed. Gallery, content proxies,
 *   and Storage RLS deny access immediately (including owner/moderator SELECT
 *   and signed-URL minting). The server then quarantines bytes via the Storage
 *   API into media-private `quarantine/<event_id>/…` so outstanding path-bound
 *   signed URLs for the original key fail. `media_assets.storage_path` keeps
 *   the original key for reinstate.
 * - Provisional 30-day reinstate window (moderator takedowns):
 *   `begin_media_reinstatement` (authz) → idempotent Storage restore →
 *   `complete_media_reinstatement`. After the window, ops purge
 *   (`npm run ops:purge-revoked-media`) deletes the quarantine key
 *   (or both original + quarantine if quarantine never completed) via the Storage API.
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

    // Path lookup is service-role only after the public eligibility check.
    const admin = createAdminClient();
    const { data: asset, error: assetError } = await admin
      .from("media_assets")
      .select(
        "storage_bucket, storage_path, content_type, visibility, moderation_status, status",
      )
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
 * Private footage preview — re-validates ownership + visible_to_surfer for the caller.
 * Withdrawal / removal yields 404 on subsequent requests. Storage paths never leave
 * the trusted server boundary.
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

    // Session-scoped inbox check: owner + preview_available (no Storage paths).
    const { data: inbox, error: inboxError } = await supabase
      .from("footage_inbox")
      .select("candidate_id, preview_available, media_type")
      .eq("candidate_id", candidateId)
      .maybeSingle();
    if (inboxError || !inbox || inbox.preview_available !== true) {
      return { ok: false, status: 404, message: "Preview is not available." };
    }

    const admin = createAdminClient();

    // Independent authorization: candidate must belong to this user and be shared.
    const { data: candidate, error: candidateError } = await admin
      .from("footage_candidates")
      .select(
        "id, media_asset_id, surfer_id, search_request_id, authorization_status",
      )
      .eq("id", candidateId)
      .eq("surfer_id", user.id)
      .eq("authorization_status", "visible_to_surfer")
      .maybeSingle();
    if (candidateError || !candidate) {
      return { ok: false, status: 404, message: "Preview is not available." };
    }

    // Fail closed on opt-out / cancelled discovery even if a stale visible row exists.
    const shareAllowed = await admin.rpc("footage_candidate_share_allowed", {
      p_surfer_id: candidate.surfer_id,
      p_search_request_id: candidate.search_request_id,
    });
    if (shareAllowed.error || shareAllowed.data !== true) {
      return { ok: false, status: 404, message: "Preview is not available." };
    }

    // Independent media availability check before any Storage read.
    const { data: asset, error: assetError } = await admin
      .from("media_assets")
      .select(
        "storage_bucket, storage_path, content_type, media_type, status, moderation_status",
      )
      .eq("id", candidate.media_asset_id)
      .maybeSingle();
    if (
      assetError ||
      !asset ||
      asset.status !== "ready" ||
      asset.moderation_status === "rejected" ||
      asset.moderation_status === "removed"
    ) {
      // Includes HERO-19 moderator takedown: removed media never streams.
      return { ok: false, status: 404, message: "Preview is not available." };
    }

    return downloadObject(
      asset.storage_bucket,
      asset.storage_path,
      asset.content_type,
      asMediaType(asset.media_type ?? inbox.media_type),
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
