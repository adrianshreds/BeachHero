import "server-only";

/**
 * Media delivery / revocation model (HERO-15):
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
 * - Moderator takedown renames the media-public object to `.revoked-<uuid>`
 *   (hard DELETE is blocked by Storage protect_delete). Orphans are retained
 *   until cleanup. Reapproval requires a live object at storage_path.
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
    const { data: resolved, error: assetError } = await admin.rpc(
      "resolve_public_gallery_storage", { p_media_id: mediaId },
    );
    const asset = Array.isArray(resolved) && resolved.length === 1 ? resolved[0] : null;
    if (assetError || !asset || !["media-public", "media-private"].includes(asset.storage_bucket) || !asset.storage_path) {
      return { ok: false, status: 404, message: "Media is not publicly available." };
    }

    const mediaType = asMediaType(listed.media_type);
    if (mediaType !== "video") {
      return downloadObject(asset.storage_bucket, asset.storage_path, asset.content_type, mediaType);
    }
    return downloadEligibleVideo(admin, mediaId, asset, mediaType);
  } catch {
    return { ok: false, status: 500, message: "Media delivery failed." };
  }
}

type DeliveryIdentity = { id: string; version: string | null; bucket: string; name: string };

function readDeliveryIdentity(data: unknown): DeliveryIdentity | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.object_id !== "string" || typeof d.bucket_id !== "string" || typeof d.name !== "string") return null;
  if (d.object_version !== null && typeof d.object_version !== "string") return null;
  return { id: d.object_id, version: d.object_version as string | null, bucket: d.bucket_id, name: d.name };
}

/**
 * HERO-80: public video bytes must be the bytes of the object that is
 * eligible. The object identity is read before and after the download (bytes
 * come from exactly that location) and eligibility is re-checked afterwards,
 * so a replacement between the gallery check and the download is never served.
 * Before the HERO-80 migration (identity function missing) the earlier
 * behavior is kept.
 */
async function downloadEligibleVideo(
  admin: ReturnType<typeof createAdminClient>,
  mediaId: string,
  asset: { storage_bucket: string; storage_path: string; content_type?: string | null },
  mediaType: "photo" | "video",
): Promise<MediaDelivery> {
  const unavailable: MediaDelivery = { ok: false, status: 404, message: "Media is not publicly available." };
  const first = await admin.rpc("trusted_media_object_identity", { p_media_id: mediaId });
  if (first.error?.code === "PGRST202") {
    return downloadObject(asset.storage_bucket, asset.storage_path, asset.content_type, mediaType);
  }
  const before = first.error ? null : readDeliveryIdentity(first.data);
  if (!before || before.bucket !== asset.storage_bucket || before.name !== asset.storage_path) return unavailable;

  const delivered = await downloadObject(before.bucket, before.name, asset.content_type, mediaType);
  if (!delivered.ok) return delivered;

  const second = await admin.rpc("trusted_media_object_identity", { p_media_id: mediaId });
  const after = second.error ? null : readDeliveryIdentity(second.data);
  if (
    !after ||
    after.id !== before.id ||
    after.version !== before.version ||
    after.bucket !== before.bucket ||
    after.name !== before.name
  ) {
    return unavailable;
  }
  const eligible = await admin.rpc("public_media_eligible", { p_media_id: mediaId });
  if (eligible.error || eligible.data !== true) return unavailable;
  return delivered;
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
