import { createClient } from "@/lib/supabase/server";
import { PUBLIC_MEDIA_LOAD_FAILED_MESSAGE } from "@/lib/media/public-media-failure";
import { mediaContentUrl } from "@/lib/media/delivery";
import { isValidCaptureLocalDate } from "@/lib/media/capture-date";
import { isMediaUuid } from "@/lib/media/owner-media-status";

export type PublicGalleryItem = {
  id: string;
  beachSlug: string;
  beachName: string;
  mediaType: "photo" | "video";
  photographerDisplayName: string;
  captureLocalDate: string;
  widthPx: number | null;
  heightPx: number | null;
  durationSeconds: number | null;
  /** App proxy URL — re-checks approval on every request; never a Storage signed URL. */
  publicUrl: string;
};

export type PublicGalleryResult =
  | { ok: true; items: PublicGalleryItem[] }
  | { ok: false; items: []; message: string };

const GALLERY_SELECT =
  "id, beach_slug, beach_name, media_type, photographer_display_name, capture_local_date, width_px, height_px, duration_seconds";

function mapRow(row: {
  id: string;
  beach_slug: string;
  beach_name: string;
  media_type: string;
  photographer_display_name: string;
  capture_local_date: string;
  width_px: number | null;
  height_px: number | null;
  duration_seconds: number | null;
}): PublicGalleryItem {
  return {
    id: row.id,
    beachSlug: row.beach_slug,
    beachName: row.beach_name,
    mediaType: row.media_type === "video" ? "video" : "photo",
    photographerDisplayName: row.photographer_display_name,
    captureLocalDate: row.capture_local_date,
    widthPx: row.width_px,
    heightPx: row.height_px,
    durationSeconds: row.duration_seconds,
    publicUrl: mediaContentUrl(row.id),
  };
}

// Re-exported for existing callers; the pure implementation lives in capture-date.ts.
export { isValidCaptureLocalDate };

export async function listPublicGalleryForBeach(
  beachSlug: string,
  options?: { limit?: number; offset?: number; captureLocalDate?: string },
): Promise<PublicGalleryResult> {
  if (options?.captureLocalDate !== undefined && !isValidCaptureLocalDate(options.captureLocalDate)) {
    return { ok: false, items: [], message: "Choose a valid capture date in YYYY-MM-DD format." };
  }
  const limit = Math.min(Math.max(options?.limit ?? 48, 1), 96);
  const offset = Math.max(options?.offset ?? 0, 0);

  try {
    const supabase = await createClient();
    let query = supabase
      .from("media_public_gallery")
      .select(GALLERY_SELECT)
      .eq("beach_slug", beachSlug);
    if (options?.captureLocalDate !== undefined) {
      query = query.eq("capture_local_date", options.captureLocalDate);
    }
    const { data, error } = await query
      .order("capture_local_date", { ascending: false })
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1);

    if (error) {
      return {
        ok: false,
        items: [],
        message: "Public gallery could not be loaded.",
      };
    }

    return { ok: true, items: (data ?? []).map(mapRow) };
  } catch {
    return {
      ok: false,
      items: [],
      message: "Public gallery could not be loaded.",
    };
  }
}

const UNAVAILABLE_MESSAGE = "This media is not publicly available.";

export async function getPublicGalleryItem(
  mediaId: string,
): Promise<
  | { ok: true; item: PublicGalleryItem }
  | { ok: false; message: string }
> {
  // A malformed or truncated id can never name public media. Answer exactly as
  // for a valid missing id, before any client or query exists, so the viewer
  // does not show a backend load failure for a bad link.
  if (!isMediaUuid(mediaId)) {
    return { ok: false, message: UNAVAILABLE_MESSAGE };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("media_public_gallery")
      .select(GALLERY_SELECT)
      .eq("id", mediaId)
      .maybeSingle();

    if (error) {
      return { ok: false, message: PUBLIC_MEDIA_LOAD_FAILED_MESSAGE };
    }
    if (!data) {
      return { ok: false, message: UNAVAILABLE_MESSAGE };
    }

    return { ok: true, item: mapRow(data) };
  } catch {
    return { ok: false, message: PUBLIC_MEDIA_LOAD_FAILED_MESSAGE };
  }
}
