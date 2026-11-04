"use server";

import { revalidatePath } from "next/cache";
import {
  BeachTimeError,
  beachLocalRangeToUtc,
  formatDateInTimeZone,
  zonedWallTimeToUtc,
} from "@/lib/auth/beach-time";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { isSurfDropCaptureLocked } from "@/lib/media/drop-capture-lock";
import {
  loadRetentionPathsForEvent,
  quarantineRetentionEvent,
} from "@/lib/media/quarantine";
import {
  MEDIA_PRIVATE_BUCKET,
  assertOwnedStoragePath,
  buildPrivateMediaPath,
  validateMediaFile,
} from "@/lib/media/upload-rules";
import { createClient } from "@/lib/supabase/server";




export type StudioActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
  dropId?: string;
  mediaId?: string;
  storagePath?: string;
  storageBucket?: string;
};

async function requirePhotographer() {
  return requireRolesOrRedirect(["photographer", "moderator"], {
    nextPath: "/studio",
  });
}

async function loadBeachTimezone(
  beachId: string,
): Promise<{ id: string; timezone: string; name: string } | null> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("beaches")
    .select("id, timezone, name")
    .eq("id", beachId)
    .eq("is_public", true)
    .maybeSingle();
  return data;
}

export async function createSurfDropAction(
  _prev: StudioActionResult | null,
  formData: FormData,
): Promise<StudioActionResult> {
  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  const title = String(formData.get("title") ?? "").trim();
  const beachId = String(formData.get("beach_id") ?? "").trim();
  const localDate = String(formData.get("capture_local_date") ?? "").trim();
  const startLocal = String(formData.get("capture_start_local") ?? "").trim();
  const endLocal = String(formData.get("capture_end_local") ?? "").trim();
  const defaultVisibility =
    String(formData.get("default_visibility") ?? "private") === "public"
      ? "public"
      : "private";

  if (!title || title.length > 120) {
    return { ok: false, message: "Enter a Surf Drop title (max 120 characters)." };
  }
  if (!beachId || !localDate || !startLocal || !endLocal) {
    return { ok: false, message: "Beach and capture window are required." };
  }

  const beach = await loadBeachTimezone(beachId);
  if (!beach) {
    return { ok: false, message: "Choose a valid public beach." };
  }

  let range;
  try {
    range = beachLocalRangeToUtc({
      approxStartLocal: startLocal.includes("T")
        ? startLocal
        : `${localDate}T${startLocal}`,
      approxEndLocal: endLocal.includes("T")
        ? endLocal
        : `${localDate}T${endLocal}`,
      localSurfDate: localDate,
      timeZone: beach.timezone,
    });
  } catch (error) {
    const message =
      error instanceof BeachTimeError
        ? error.message
        : "Invalid beach-local capture times.";
    return { ok: false, message };
  }

  const { data, error } = await supabase
    .from("surf_drops")
    .insert({
      photographer_id: userId,
      beach_id: beach.id,
      title,
      capture_start_at: range.startUtc.toISOString(),
      capture_end_at: range.endUtc.toISOString(),
      capture_local_date: localDate,
      default_visibility: defaultVisibility,
      status: "ready",
    })
    .select("id")
    .single();

  if (error || !data) {
    return {
      ok: false,
      message: error?.message ?? "Could not create Surf Drop.",
    };
  }

  revalidatePath("/studio/drops");
  return {
    ok: true,
    dropId: data.id,
    redirectTo: `/studio/drops/${data.id}`,
    message: "Surf Drop created. Uploads stay private until moderation approves publication.",
  };
}

export async function prepareMediaUploadAction(input: {
  beachId: string;
  surfDropId?: string | null;
  mimeType: string;
  sizeBytes: number;
  captureTakenLocal: string;
  captureLocalDate: string;
  intendedVisibility?: "private" | "public";
}): Promise<StudioActionResult> {
  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  const validated = validateMediaFile({
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
  });
  if (!validated.ok) {
    return { ok: false, message: validated.message };
  }

  const beach = await loadBeachTimezone(input.beachId);
  if (!beach) {
    return { ok: false, message: "Choose a valid public beach." };
  }

  let captureTakenAt: string;
  try {
    const wall = input.captureTakenLocal.includes("T")
      ? input.captureTakenLocal
      : `${input.captureLocalDate}T${input.captureTakenLocal}`;
    const instant = zonedWallTimeToUtc(wall, beach.timezone);
    if (formatDateInTimeZone(instant, beach.timezone) !== input.captureLocalDate) {
      return {
        ok: false,
        message: "Capture date must match the beach-local capture time.",
      };
    }
    captureTakenAt = instant.toISOString();
  } catch (error) {
    const message =
      error instanceof BeachTimeError
        ? error.message
        : "Invalid beach-local capture time.";
    return { ok: false, message };
  }

  if (input.surfDropId) {
    const { data: drop } = await supabase
      .from("surf_drops")
      .select("id, photographer_id, beach_id")
      .eq("id", input.surfDropId)
      .maybeSingle();
    if (!drop || drop.photographer_id !== userId) {
      return { ok: false, message: "Surf Drop not found for your account." };
    }
    if (drop.beach_id !== beach.id) {
      return {
        ok: false,
        message: "Media beach must match the Surf Drop beach.",
      };
    }
  }

  const mediaId = crypto.randomUUID();
  const storagePath = buildPrivateMediaPath({
    photographerId: userId,
    mediaId,
    mime: validated.mime,
  });

  const visibility =
    input.intendedVisibility === "public" ? "public" : "private";

  const { error } = await supabase.from("media_assets").insert({
    id: mediaId,
    photographer_id: userId,
    beach_id: beach.id,
    surf_drop_id: input.surfDropId ?? null,
    media_type: validated.mediaType,
    storage_bucket: MEDIA_PRIVATE_BUCKET,
    storage_path: storagePath,
    visibility,
    moderation_status: "pending",
    status: "uploading",
    capture_taken_at: captureTakenAt,
    capture_local_date: input.captureLocalDate,
    declared_byte_size: input.sizeBytes,
    content_type: validated.mime,
  });


  if (error) {
    return {
      ok: false,
      message: error.message || "Could not reserve media upload.",
    };
  }

  return {
    ok: true,
    mediaId,
    storagePath,
    storageBucket: MEDIA_PRIVATE_BUCKET,
  };
}

export async function finalizeMediaUploadAction(input: {
  mediaId: string;
}): Promise<StudioActionResult> {
  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  const { data: media, error: loadError } = await supabase
    .from("media_assets")
    .select(
      "id, photographer_id, storage_path, storage_bucket, status, declared_byte_size, content_type",
    )
    .eq("id", input.mediaId)
    .maybeSingle();

  if (loadError || !media || media.photographer_id !== userId) {
    return { ok: false, message: "Media not found for your account." };
  }
  if (!assertOwnedStoragePath(userId, media.storage_path)) {
    return { ok: false, message: "Invalid storage path ownership." };
  }
  if (media.storage_bucket !== MEDIA_PRIVATE_BUCKET) {
    return { ok: false, message: "Only private uploads can be finalized here." };
  }
  if (media.status !== "uploading") {
    return { ok: false, message: "Only uploading media can be finalized." };
  }

  // Database RPC verifies storage.objects size/MIME and is the only authorized
  // path for ordinary clients to transition uploading → ready.
  const { data: finalized, error } = await supabase.rpc("finalize_media_upload", {
    p_media_id: media.id,
  });

  if (error || !finalized) {
    return {
      ok: false,
      message: error?.message || "Could not finalize upload.",
    };
  }

  revalidatePath("/studio/drops");
  revalidatePath("/studio/upload");
  return { ok: true, mediaId: media.id, message: "Upload ready (private)." };
}

export async function markMediaUploadFailedAction(
  mediaId: string,
): Promise<StudioActionResult> {
  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  // Enum has no "failed"; remove the uploading reservation so retry can recreate.
  const { error } = await supabase
    .from("media_assets")
    .delete()
    .eq("id", mediaId)
    .eq("photographer_id", userId)
    .eq("status", "uploading")
    .eq("moderation_status", "pending")
    .eq("storage_bucket", MEDIA_PRIVATE_BUCKET);

  if (error) {
    return { ok: false, message: error.message };
  }
  return { ok: true, mediaId };
}


export async function requestMediaPublicationAction(
  mediaId: string,
): Promise<StudioActionResult> {
  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  const { data: media } = await supabase
    .from("media_assets")
    .select("id, photographer_id, status, moderation_status")
    .eq("id", mediaId)
    .maybeSingle();

  if (!media || media.photographer_id !== userId) {
    return { ok: false, message: "Media not found for your account." };
  }
  if (media.status !== "ready") {
    return { ok: false, message: "Finish the upload before requesting publication." };
  }
  if (media.moderation_status === "approved") {
    return { ok: false, message: "Already approved by moderation." };
  }

  // Visibility may become public while moderation stays pending — gallery still hidden.
  const { error } = await supabase
    .from("media_assets")
    .update({ visibility: "public" })
    .eq("id", mediaId)
    .eq("photographer_id", userId);

  if (error) {
    return { ok: false, message: error.message };
  }

  revalidatePath("/studio/drops");
  return {
    ok: true,
    mediaId,
    message:
      "Submitted for public gallery review. It stays private until a moderator approves.",
  };
}

export async function updateSurfDropAction(
  _prev: StudioActionResult | null,
  formData: FormData,
): Promise<StudioActionResult> {
  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  const dropId = String(formData.get("drop_id") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const localDate = String(formData.get("capture_local_date") ?? "").trim();
  const startLocal = String(formData.get("capture_start_local") ?? "").trim();
  const endLocal = String(formData.get("capture_end_local") ?? "").trim();
  const defaultVisibility =
    String(formData.get("default_visibility") ?? "private") === "public"
      ? "public"
      : "private";

  if (!dropId || !title || title.length > 120) {
    return { ok: false, message: "Drop title is required (max 120 characters)." };
  }

  const { data: existing } = await supabase
    .from("surf_drops")
    .select(
      "id, photographer_id, beach_id, capture_local_date, capture_start_at, capture_end_at, capture_locked_at",
    )
    .eq("id", dropId)
    .maybeSingle();
  if (!existing || existing.photographer_id !== userId) {
    return { ok: false, message: "Surf Drop not found for your account." };
  }

  const { data: linkedMedia, error: linkedMediaError } = await supabase
    .from("media_assets")
    .select("visibility, moderation_status, status")
    .eq("surf_drop_id", dropId)
    .eq("photographer_id", userId);

  // Fail closed: if we cannot verify linked media, do not rewrite capture fields.
  if (linkedMediaError) {
    return {
      ok: false,
      message:
        "Could not verify linked media before updating capture metadata. Try again.",
    };
  }

  const captureLocked = isSurfDropCaptureLocked(linkedMedia, {
    captureLockedAt: existing.capture_locked_at,
  });
  if (captureLocked) {
    // Title / default visibility may still change; capture provenance stays fixed.
    const { error } = await supabase
      .from("surf_drops")
      .update({
        title,
        default_visibility: defaultVisibility,
      })
      .eq("id", dropId)
      .eq("photographer_id", userId);

    if (error) {
      return { ok: false, message: error.message };
    }

    revalidatePath("/studio/drops");
    revalidatePath(`/studio/drops/${dropId}`);
    return {
      ok: true,
      dropId,
      message:
        "Title/visibility updated. Capture date and window stay locked because media in this drop is under review or already published.",
      redirectTo: `/studio/drops/${dropId}`,
    };
  }

  const beach = await loadBeachTimezone(existing.beach_id);
  if (!beach) {
    return { ok: false, message: "Beach missing for this drop." };
  }

  let range;
  try {
    range = beachLocalRangeToUtc({
      approxStartLocal: startLocal.includes("T")
        ? startLocal
        : `${localDate}T${startLocal}`,
      approxEndLocal: endLocal.includes("T")
        ? endLocal
        : `${localDate}T${endLocal}`,
      localSurfDate: localDate,
      timeZone: beach.timezone,
    });
  } catch (error) {
    const message =
      error instanceof BeachTimeError
        ? error.message
        : "Invalid beach-local capture times.";
    return { ok: false, message };
  }

  const { error } = await supabase
    .from("surf_drops")
    .update({
      title,
      capture_start_at: range.startUtc.toISOString(),
      capture_end_at: range.endUtc.toISOString(),
      capture_local_date: localDate,
      default_visibility: defaultVisibility,
    })
    .eq("id", dropId)
    .eq("photographer_id", userId);

  if (error) {
    return { ok: false, message: error.message };
  }

  revalidatePath("/studio/drops");
  revalidatePath(`/studio/drops/${dropId}`);
  return {
    ok: true,
    dropId,
    message: "Surf Drop updated.",
    redirectTo: `/studio/drops/${dropId}`,
  };
}

export async function keepMediaPrivateAction(
  mediaId: string,
): Promise<StudioActionResult> {

  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  const { error } = await supabase
    .from("media_assets")
    .update({ visibility: "private" })
    .eq("id", mediaId)
    .eq("photographer_id", userId)
    .neq("moderation_status", "approved");

  if (error) {
    return { ok: false, message: error.message };
  }
  revalidatePath("/studio/drops");
  return { ok: true, mediaId, message: "Kept private." };
}

/**
 * Owner withdrawal of ready media into the HERO-19 retention lifecycle:
 * status=removed (blocks Storage SELECT / delivery), quarantine via Storage API,
 * purge after the provisional appeal window.
 */
export async function withdrawOwnMediaAction(
  mediaId: string,
  reason = "owner withdrawal",
): Promise<StudioActionResult> {
  const { userId } = await requirePhotographer();
  const supabase = await createClient();

  const { data: media } = await supabase
    .from("media_assets")
    .select("id, photographer_id, status")
    .eq("id", mediaId)
    .maybeSingle();

  if (!media || media.photographer_id !== userId) {
    return { ok: false, message: "Media not found for your account." };
  }
  if (media.status !== "ready") {
    return {
      ok: false,
      message: "Only ready media can be withdrawn into retention.",
    };
  }

  const { data: receipt, error } = await supabase.rpc("withdraw_own_media_asset", {
    p_media_id: mediaId,
    p_reason: reason,
  });

  if (error) {
    const msg = error.message ?? "";
    if (/only the media owner/i.test(msg)) {
      return { ok: false, message: "Only the media owner may withdraw." };
    }
    if (/already removed|active retention/i.test(msg)) {
      return { ok: false, message: "Media is already in the retention lifecycle." };
    }
    return { ok: false, message: error.message };
  }

  const eventId =
    receipt && typeof receipt === "object" && "event_id" in receipt
      ? String((receipt as { event_id: string }).event_id)
      : null;
  let message =
    "Media withdrawn. Access is blocked. Bytes are quarantined for the provisional retention window, then eligible for purge.";
  if (eventId) {
    const paths = await loadRetentionPathsForEvent(eventId);
    if (paths) {
      const quarantined = await quarantineRetentionEvent(
        eventId,
        paths.sourceBucket,
        paths.sourcePath,
        paths.quarantineBucket,
        paths.quarantinePath,
      );
      if (!quarantined.ok) {
        message =
          "Media withdrawn and access is blocked. Storage quarantine is pending and will be retried by ops reconcile.";
      }
    }
  }

  revalidatePath("/studio/media");
  revalidatePath("/studio/drops");
  return { ok: true, mediaId, message };
}
