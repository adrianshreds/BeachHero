import { createClient } from "@/lib/supabase/server";
import { isMediaUuid } from "@/lib/media/owner-media-status";
import { parseShakaSummary, type ShakaSummary } from "@/lib/media/shaka-summary";

/**
 * Public shaka summary for one published item. Null hides the shaka panel: the
 * item is not public, the database has no shaka support yet, or the lookup
 * failed. Viewing the media never depends on this call.
 */
export async function getMediaShakaSummary(mediaId: string): Promise<ShakaSummary | null> {
  if (!isMediaUuid(mediaId)) return null;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("media_shaka_summary", { p_media_id: mediaId });
    if (error) return null;
    return parseShakaSummary(data);
  } catch {
    return null;
  }
}
