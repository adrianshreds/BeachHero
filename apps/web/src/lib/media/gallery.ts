import { createClient } from "@/lib/supabase/server";
import { mintPublicGallerySignedUrl } from "@/lib/media/public-url";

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
  publicUrl: string;
};

export type PublicGalleryResult =
  | { ok: true; items: PublicGalleryItem[] }
  | { ok: false; items: []; message: string };

export async function listPublicGalleryForBeach(
  beachSlug: string,
  options?: { limit?: number; offset?: number },
): Promise<PublicGalleryResult> {
  const limit = Math.min(Math.max(options?.limit ?? 48, 1), 96);
  const offset = Math.max(options?.offset ?? 0, 0);

  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("media_public_gallery")
      .select(
        "id, beach_slug, beach_name, media_type, photographer_display_name, capture_local_date, width_px, height_px, duration_seconds, storage_bucket, storage_path",
      )
      .eq("beach_slug", beachSlug)
      .order("capture_local_date", { ascending: false })
      .order("uploaded_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      return {
        ok: false,
        items: [],
        message: "Public gallery could not be loaded.",
      };
    }

    const items: PublicGalleryItem[] = [];
    for (const row of data ?? []) {
      const url = await mintPublicGallerySignedUrl(
        row.storage_bucket,
        row.storage_path,
      );
      if (!url) continue;
      items.push({
        id: row.id,
        beachSlug: row.beach_slug,
        beachName: row.beach_name,
        mediaType: row.media_type === "video" ? "video" : "photo",
        photographerDisplayName: row.photographer_display_name,
        captureLocalDate: row.capture_local_date,
        widthPx: row.width_px,
        heightPx: row.height_px,
        durationSeconds: row.duration_seconds,
        publicUrl: url,
      });
    }

    return { ok: true, items };
  } catch {
    return {
      ok: false,
      items: [],
      message: "Public gallery could not be loaded.",
    };
  }
}

export async function getPublicGalleryItem(
  mediaId: string,
): Promise<
  | { ok: true; item: PublicGalleryItem }
  | { ok: false; message: string }
> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("media_public_gallery")
      .select(
        "id, beach_slug, beach_name, media_type, photographer_display_name, capture_local_date, width_px, height_px, duration_seconds, storage_bucket, storage_path",
      )
      .eq("id", mediaId)
      .maybeSingle();

    if (error) {
      return { ok: false, message: "Media could not be loaded." };
    }
    if (!data) {
      return { ok: false, message: "This media is not publicly available." };
    }

    const url = await mintPublicGallerySignedUrl(
      data.storage_bucket,
      data.storage_path,
    );
    if (!url) {
      return { ok: false, message: "This media is not publicly available." };
    }

    return {
      ok: true,
      item: {
        id: data.id,
        beachSlug: data.beach_slug,
        beachName: data.beach_name,
        mediaType: data.media_type === "video" ? "video" : "photo",
        photographerDisplayName: data.photographer_display_name,
        captureLocalDate: data.capture_local_date,
        widthPx: data.width_px,
        heightPx: data.height_px,
        durationSeconds: data.duration_seconds,
        publicUrl: url,
      },
    };
  } catch {
    return { ok: false, message: "Media could not be loaded." };
  }
}
