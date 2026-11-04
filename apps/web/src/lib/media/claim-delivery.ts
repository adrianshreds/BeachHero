import "server-only";

import { UUID_PATTERN } from "@/lib/claims";
import { fetchUserRoles } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { MediaDelivery } from "@/lib/media/delivery";

/** Reviewers receive bytes only; claim visibility by itself is never a media grant. */
export async function loadClaimReviewContent(claimId: string): Promise<MediaDelivery> {
  const unavailable = { ok: false as const, status: 404, message: "Preview unavailable." };
  if (!UUID_PATTERN.test(claimId)) return unavailable;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, status: 401, message: "Sign in required." };
    const roles = await fetchUserRoles(supabase, user.id);
    const { data: claim, error } = await supabase.from("identity_claims")
      .select("id,media_asset_id,surfer_id,photographer_id,status")
      .eq("id", claimId).maybeSingle();
    if (error || !claim) return unavailable;
    const owner = roles.includes("photographer") && claim.photographer_id === user.id;
    const reviewer = roles.includes("moderator") && claim.status === "disputed"
      && claim.surfer_id !== user.id && claim.photographer_id !== user.id;
    if (!owner && !reviewer) return unavailable;

    // Privileged storage lookup occurs only after authenticated ownership/review checks.
    const admin = createAdminClient();
    const { data: media, error: mediaError } = await admin.from("media_assets")
      .select("photographer_id,storage_bucket,storage_path,content_type,media_type,status,moderation_status")
      .eq("id", claim.media_asset_id).eq("photographer_id", claim.photographer_id).maybeSingle();
    if (mediaError || !media || media.status !== "ready"
      || ["removed", "rejected"].includes(media.moderation_status)
      || !["media-private", "media-public"].includes(media.storage_bucket)) return unavailable;

    const { data: object, error: downloadError } = await admin.storage.from(media.storage_bucket).download(media.storage_path);
    if (downloadError || !object) return unavailable;
    // Recheck review authority after storage I/O so a resolved dispute stops previewing.
    if (!owner) {
      const { data: current } = await supabase.from("identity_claims").select("status")
        .eq("id", claim.id).eq("status", "disputed").maybeSingle();
      if (!current) return unavailable;
    }
    const mediaType = media.media_type === "video" ? "video" : "photo";
    return { ok: true, bytes: await object.arrayBuffer(), mediaType,
      contentType: media.content_type || (mediaType === "video" ? "video/mp4" : "image/jpeg") };
  } catch {
    return { ok: false, status: 500, message: "Preview could not be loaded." };
  }
}
