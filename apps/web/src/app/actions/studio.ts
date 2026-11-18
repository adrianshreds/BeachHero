"use server";

import { revalidatePath } from "next/cache";
import * as beachTime from "@/lib/auth/beach-time";
import {
  BeachTimeError,
  beachLocalRangeToUtc,
} from "@/lib/auth/beach-time";
import { parseCaptureFacts } from "@/lib/media/capture-time";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { isSurfDropCaptureLocked } from "@/lib/media/drop-capture-lock";
import {
  MEDIA_MAX_BYTES,
  MEDIA_PRIVATE_BUCKET,
  assertOwnedStoragePath,
  buildPrivateMediaPath,
  validateMediaFile,
} from "@/lib/media/upload-rules";
import {
  isStaleDurationError,
  measureAndRecordVideoDuration,
  type TrustedDurationRpc,
} from "@/lib/media/trusted-video-duration";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";




type CaptureDropRow = {
  id: string;
  photographer_id: string;
  beach_id: string;
  capture_local_date: string;
  capture_start_at: string;
  capture_end_at: string;
};

export type StudioActionResult = {
  ok: boolean;
  message?: string;
  redirectTo?: string;
  dropId?: string;
  mediaId?: string;
  storagePath?: string;
  storageBucket?: string;
  /**
   * Typed, definite refusal: the server read the stored video bytes and they
   * are over 20 seconds or their length cannot be verified. Nothing changed.
   */
  rejection?: "video_duration";
  /**
   * HERO-80: definite, nothing changed. The server-side duration check for the
   * stored video stopped (not measurable right now, the object changed while it
   * was measured, or the database found the measurement stale) before the
   * finalize/publish step took effect. For publication, the server had first
   * confirmed the video is not public. The same saved file can be retried
   * without uploading it again.
   */
  stopped?: "duration_verification";
  /**
   * Publication only: the video was already public before this request, so
   * nothing was sent and nothing changed. Report the existing publication.
   */
  alreadyPublic?: true;
};

/**
 * Publication-path copy for a typed duration refusal. Only returned after the
 * public lookup answered "not public" and no publication request was sent, so
 * it may say the video is not public. The video may already be ready, so it
 * never says the file was "not made ready".
 */
function publicationDurationMessage(reason: string): string {
  return reason === "too_long"
    ? "Not published. BeachHero measured the stored video and it is longer than 20 seconds, so it stays private and was not made public. Trim the clip to 20 seconds or less and upload it as a new file; BeachHero does not trim videos automatically."
    : "Not published. BeachHero could not confirm from the stored file that this video is 20 seconds or less, so it stays private and was not made public. Export a new MP4 or MOV of 20 seconds or less and upload it as a new file.";
}

/** HERO-80: service-role client for the server-only duration record; null if not configured. */
function trustedDurationClient(): TrustedDurationRpc | null {
  try {
    return createAdminClient() as unknown as TrustedDurationRpc;
  } catch {
    return null;
  }
}

const STALE_DURATION_MESSAGE =
  "BeachHero could not confirm the stored video's length for this exact file, so nothing changed. Try again in a moment.";

function isVideoContentType(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().toLowerCase().startsWith("video/");
}

async function requirePhotographer() {
  return requireRolesOrRedirect("signed-in-account", {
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
  /** Optional beach-local HH:mm; blank means the exact time is unknown. */
  captureTakenLocal?: string | null;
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

  // Beach + beach-local date are required; exact time is optional and an
  // unknown time is stored as NULL (never midnight, now, or upload time).
  let drop: CaptureDropRow | null = null;
  if (input.surfDropId) {
    const { data } = await supabase
      .from("surf_drops")
      .select("id, photographer_id, beach_id, capture_local_date, capture_start_at, capture_end_at")
      .eq("id", input.surfDropId)
      .maybeSingle();
    drop = data;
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

  const facts = parseCaptureFacts({
    captureLocalDate: input.captureLocalDate,
    captureTakenLocal: input.captureTakenLocal,
    timeZone: beach.timezone,
    beachTime,
    drop: drop
      ? {
          captureLocalDate: drop.capture_local_date,
          captureStartAt: drop.capture_start_at,
          captureEndAt: drop.capture_end_at,
        }
      : null,
  });
  if (!facts.ok) {
    return { ok: false, message: facts.message };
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
    capture_taken_at: facts.captureTakenAt,
    capture_local_date: facts.captureLocalDate,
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
      "id, photographer_id, storage_path, storage_bucket, status, declared_byte_size, content_type, media_type",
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

  // HERO-43: a video becomes ready only after its actual stored bytes measure
  // 20 seconds or less. Photos skip this; the 50 MiB ceiling is still enforced
  // separately by the bucket, the reservation and the RPC below.
  if (media.media_type === "video" || isVideoContentType(media.content_type)) {
    // HERO-80: the measurement is recorded server-side for this exact stored
    // object version; finalize_media_upload refuses a video without it.
    const duration = await measureAndRecordVideoDuration(trustedDurationClient(), supabase.storage, {
      mediaId: media.id,
      bucket: media.storage_bucket,
      path: media.storage_path,
      declaredByteSize: media.declared_byte_size,
      maxBytes: MEDIA_MAX_BYTES,
    });
    if (!duration.ok) {
      return duration.verdict === "rejected"
        ? { ok: false, mediaId: media.id, rejection: "video_duration", message: duration.message }
        : { ok: false, mediaId: media.id, stopped: "duration_verification", message: duration.message };
    }
  }

  // Database RPC verifies storage.objects size/MIME and is the only authorized
  // path for ordinary clients to transition uploading → ready.
  const { data: finalized, error } = await supabase.rpc("finalize_media_upload", {
    p_media_id: media.id,
  });

  if (error || !finalized) {
    if (isStaleDurationError(error?.message)) {
      return { ok: false, mediaId: media.id, stopped: "duration_verification", message: STALE_DURATION_MESSAGE };
    }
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
  await requirePhotographer();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(mediaId)) {
    return { ok: false, message: "Invalid media id." };
  }
  const supabase = await createClient();

  // HERO-43/HERO-80: re-measure the stored bytes before any video goes public,
  // including videos finalized before this check existed, and record that
  // measurement for this exact object version. publish_owned_media refuses a
  // video whose binding is missing or no longer matches the stored object.
  const { data: media } = await supabase
    .from("media_assets")
    .select("id, storage_bucket, storage_path, declared_byte_size, content_type, media_type")
    .eq("id", mediaId)
    .maybeSingle();
  if (!media) {
    return { ok: false, message: "Media not found for your account." };
  }
  if (media.media_type === "video" || isVideoContentType(media.content_type)) {
    // A retry on a video that is already public must not report "Not
    // published" because of this newer check: report what is true and change
    // nothing (no publication call, so no re-publication race). If the lookup
    // fails, current visibility is unknown: change nothing and return an
    // untyped failure, which the client reports as an unknown outcome to retry,
    // never as a definite "Not published".
    const current = await supabase.rpc("public_media_eligible", { p_media_id: mediaId });
    if (current.error || typeof current.data !== "boolean") {
      return {
        ok: false,
        mediaId,
        message: "BeachHero could not confirm whether this video is already public, so nothing changed. Try again in a moment.",
      };
    }
    if (current.data === true) {
      return { ok: true, mediaId, alreadyPublic: true, message: "Already published publicly. Nothing changed." };
    }
    const duration = await measureAndRecordVideoDuration(trustedDurationClient(), supabase.storage, {
      mediaId,
      bucket: media.storage_bucket,
      path: media.storage_path,
      declaredByteSize: media.declared_byte_size,
      maxBytes: MEDIA_MAX_BYTES,
    });
    if (!duration.ok) {
      return duration.verdict === "rejected"
        ? { ok: false, mediaId, rejection: "video_duration", message: publicationDurationMessage(duration.reason) }
        : { ok: false, mediaId, stopped: "duration_verification", message: duration.message };
    }
  }

  const { data, error } = await supabase.rpc("publish_owned_media", { p_media_id: mediaId });
  if (error || data !== mediaId) {
    if (isStaleDurationError(error?.message)) {
      return { ok: false, mediaId, stopped: "duration_verification", message: STALE_DURATION_MESSAGE };
    }
    return { ok: false, message: error?.message || "Publication was not confirmed." };
  }
  revalidatePath("/studio/drops");
  revalidatePath("/studio/media");
  revalidatePath("/beaches");
  return { ok: true, mediaId, message: "Published publicly. Reports and takedowns still apply." };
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

export async function keepMediaPrivateAction(mediaId: string): Promise<StudioActionResult> {
  await requirePhotographer();
  if (!/^[0-9a-f-]{36}$/i.test(mediaId)) return { ok: false, message: "Invalid media id." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("withdraw_owned_media_publication", { p_media_id: mediaId });
  if (error || data !== mediaId) return { ok: false, message: error?.message || "Withdrawal was not confirmed." };
  revalidatePath("/studio/drops");
  revalidatePath("/studio/media");
  revalidatePath("/beaches");
  return { ok: true, mediaId, message: "Owner publication withdrawn. Legacy moderator publication is unchanged." };
}
