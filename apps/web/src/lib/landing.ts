import type { Db } from "@/lib/db/types";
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

type LatestRow = { id: string; kind: "photo" | "clip"; caption: string | null; captured_on: string; beach_name: string };

/**
 * The newest public captures. The list comes from a function that keeps only
 * published captures with a validated public rendition before it orders and
 * limits, the same for guests, owners and moderators.
 */
export async function latestCaptures(supabase: Db) {
  // Keep the gallery entry usable even when the discovery upstream hangs.
  const deadline = AbortSignal.timeout(4_000);
  const { data, error } = await supabase.rpc("latest_public_captures", { p_limit: LANDING_LIMIT }).abortSignal(deadline);
  if (error) return { captures: [], failed: true };
  const captures = ((data ?? []) as LatestRow[]).map((row): LandingCapture => ({
    id: row.id, kind: row.kind, caption: row.caption, captured_on: row.captured_on, beaches: { name: row.beach_name },
  }));
  return { captures, failed: false };
}

export type LandingBeach = {
  id: LandingBeachId;
  name: string;
  position: { lat: number; lng: number };
  clip: { id: string; shakas: number } | null;
};

type WeeklyClip = { beach_id: string; media_id: string; shaka_count: number };

export async function weeklyBeachClips(supabase: Db) {
  const deadline = AbortSignal.timeout(4_000);
  const [beaches, ranked] = await Promise.all([
    supabase.query<{ id: string; name: string }>("select id, name from public.beaches", [], { signal: deadline }),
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
