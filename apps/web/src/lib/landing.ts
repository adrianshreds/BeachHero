import type { Db } from "@/lib/db/types";
import { BEACH_PLACES } from "./beach-geography";
import { LANDING_BEACH_IDS, type LandingBeachId } from "./landing-beach";
import { SURF_SPOTS } from "./maps/surf-spots";

type Clip = { id: string; shakas: number } | null;

export type LandingBeach = {
  id: LandingBeachId;
  name: string;
  position: { lat: number; lng: number };
  clip: Clip;
};

// A catalogue surf spot that is a BeachHero beach (20261215000000_catalogue_beaches.sql): it takes clips like the
// five. Its position, place line and credits stay in the catalogue file the map already ships (SURF_SPOTS).
export type LandingSpot = { id: string; name: string; clip: Clip };

type WeeklyClip = { beach_id: string; media_id: string; shaka_count: number };

export async function weeklyBeachClips(db: Db) {
  const deadline = AbortSignal.timeout(4_000);
  const [beaches, ranked] = await Promise.all([
    db.query<{ id: string; name: string }>("select id, name from public.beaches", [], { signal: deadline }),
    db.rpc("landing_weekly_clips").abortSignal(deadline),
  ]);
  const names = new Map(beaches.data?.map(({ id, name }) => [id, name]));
  const clips = new Map((ranked.data as WeeklyClip[] | null)?.map((clip) => [clip.beach_id, clip]));
  const clipAt = (id: string): Clip => {
    const clip = clips.get(id);
    return clip && !ranked.error ? { id: clip.media_id, shakas: Number(clip.shaka_count) } : null;
  };
  const featured = LANDING_BEACH_IDS.flatMap((id): LandingBeach[] => {
    const name = names.get(id);
    // The pilot’s public pin names are also available if the beach lookup times out.
    const place = BEACH_PLACES[id];
    if (!place || (!name && !beaches.error)) return [];
    return [{ id, name: name ?? fallbackNames[id], position: place.position, clip: clipAt(id) }];
  });
  return {
    failed: Boolean(beaches.error || ranked.error),
    beaches: featured,
    // A spot without a database row (a database before the catalogue migration) is left out, and the map shows
    // it as reference only. If the lookup itself fails, every spot is offered, under its catalogue name, with the
    // weekly read marked as failed, just as the five are.
    // A featured beach that is also a catalogue spot (Playa Hermosa - Osa Peninsula) is listed once, as featured;
    // on a database without its row it is neither, and the map keeps it as a reference spot.
    spots: SURF_SPOTS.flatMap(({ id, name }): LandingSpot[] => {
      if (featured.some((item) => item.id === id)) return [];
      const listed = names.get(id);
      if (!listed && !beaches.error) return [];
      return [{ id, name: listed ?? name, clip: clipAt(id) }];
    }),
  };
}

const fallbackNames: Record<LandingBeachId, string> = {
  tamarindo: "Tamarindo", "santa-teresa": "Santa Teresa", dominical: "Dominical",
  "playa-hermosa-osa-peninsula-r14207463": "Playa Hermosa - Osa Peninsula", uvita: "Playa Chaman", pavones: "Pavones",
};
