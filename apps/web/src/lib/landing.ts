import type { SupabaseClient } from "@supabase/supabase-js";
import { BEACH_PLACES } from "./beach-geography";
import { LANDING_BEACH_IDS, type LandingBeachId } from "./landing-beach";

export const LANDING_LIMIT = 6;

export type LandingCapture = {
  id: string;
  kind: "photo" | "clip";
  caption: string | null;
  captured_on: string;
  beaches: { name: string };
};

/**
 * The newest public captures. The filters are explicit because owners and moderators
 * can read drafts and hidden rows through their own session.
 */
function publicCaptures(supabase: SupabaseClient) {
  return supabase
    .from("media")
    .select("id, kind, caption, captured_on, beaches!inner(name)")
    .eq("status", "published")
    .is("deleting_at", null)
    .order("captured_on", { ascending: false })
    .order("published_at", { ascending: false })
    .order("id", { ascending: false });
}

export async function latestCaptures(supabase: SupabaseClient) {
  // Keep the gallery entry usable even when the discovery upstream hangs.
  const deadline = AbortSignal.timeout(4_000);
  const { data, error } = await publicCaptures(supabase).limit(LANDING_LIMIT).abortSignal(deadline);
  if (error) return { captures: [], failed: true };
  return { captures: (data ?? []) as unknown as LandingCapture[], failed: false };
}

export type LandingBeach = {
  id: LandingBeachId;
  name: string;
  position: { lat: number; lng: number };
  clip: { id: string; shakas: number } | null;
};

type WeeklyClip = { beach_id: string; media_id: string; shaka_count: number };

export async function weeklyBeachClips(supabase: SupabaseClient) {
  const deadline = AbortSignal.timeout(4_000);
  const [beaches, ranked] = await Promise.all([
    supabase.from("beaches").select("id, name").abortSignal(deadline),
    supabase.rpc("landing_weekly_clips").abortSignal(deadline),
  ]);
  const names = new Map(beaches.data?.map(({ id, name }) => [id, name]));
  const clips = new Map((ranked.data as WeeklyClip[] | null)?.map((clip) => [clip.beach_id, clip]));
  return {
    failed: Boolean(beaches.error || ranked.error),
    beaches: LANDING_BEACH_IDS.flatMap((id): LandingBeach[] => {
      const name = names.get(id);
      // The pilot’s public pin names are also available if the beach lookup times out.
      const place = BEACH_PLACES[id];
      if (!place || (!name && !beaches.error)) return [];
      const clip = clips.get(id);
      return [{ id, name: name ?? fallbackNames[id], position: place.position,
        clip: clip && !ranked.error ? { id: clip.media_id, shakas: Number(clip.shaka_count) } : null }];
    }),
  };
}

const fallbackNames: Record<LandingBeachId, string> = {
  tamarindo: "Tamarindo", "santa-teresa": "Santa Teresa", dominical: "Playa Dominical",
  uvita: "Playa Uvita", pavones: "Pavones",
};
