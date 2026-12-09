import type { Fix } from "./beach-detect";

export const NEARBY_DISTANCE_METRES = 50_000;
export const MAX_NEARBY_ACCURACY_METRES = 25_000;

// North to south, including the three close pins on the central Pacific coast: Playa Hermosa - Osa Peninsula
// (its catalogue id) sits between Dominical and Playa Chaman.
export const PLAYA_HERMOSA_OSA_ID = "playa-hermosa-osa-peninsula-r14207463";
export const LANDING_BEACH_IDS = ["tamarindo", "santa-teresa", "dominical", PLAYA_HERMOSA_OSA_ID, "uvita", "pavones"] as const;
export type LandingBeachId = typeof LANDING_BEACH_IDS[number];
type Position = { lat: number; lng: number };
type Candidate = { id: string; position: Position };
type Nearby = { kind: "match"; beachId: string } | { kind: "none" | "imprecise" };

function distanceMetres(latitude: number, longitude: number, position: Position) {
  const radians = Math.PI / 180;
  const deltaLatitude = (position.lat - latitude) * radians;
  const deltaLongitude = (position.lng - longitude) * radians;
  const haversine = Math.sin(deltaLatitude / 2) ** 2 + Math.cos(latitude * radians) *
    Math.cos(position.lat * radians) * Math.sin(deltaLongitude / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, haversine))));
}

export type NearbyBeaches = { kind: "match"; beachIds: string[] } | { kind: "none" | "imprecise" };

const usable = ({ latitude, longitude, accuracy }: Fix) =>
  [latitude, longitude, accuracy].every(Number.isFinite) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 &&
  accuracy >= 0 && accuracy <= MAX_NEARBY_ACCURACY_METRES;

// Every listed beach within 50 km (inclusive), nearest first, ties by ID. Only public beach IDs leave
// the call: the reading is compared here and dropped, never returned, stored or handed to the map.
export function nearbyLandingBeaches(fix: Fix, beaches: readonly Candidate[]): NearbyBeaches {
  if (!usable(fix)) return { kind: "imprecise" };
  const found: { id: string; distance: number }[] = [];
  const seen = new Set<string>();
  for (const { id, position } of beaches) {
    if (seen.has(id)) continue;
    const distance = distanceMetres(fix.latitude, fix.longitude, position);
    if (!(distance <= NEARBY_DISTANCE_METRES)) continue;
    seen.add(id);
    found.push({ id, distance });
  }
  found.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return found.length ? { kind: "match", beachIds: found.map(({ id }) => id) } : { kind: "none" };
}

// Only the selected public beach ID survives the call. No location is retained.
export function nearestLandingBeach(fix: Fix, beaches: readonly Candidate[]): Nearby {
  const result = nearbyLandingBeaches(fix, beaches);
  return result.kind === "match" ? { kind: "match", beachId: result.beachIds[0] } : result;
}

// The Osa coast, shown when the visitor allowed the check and no listed beach is within 50 km.
export const OSA_BEACH_IDS = ["dominical", PLAYA_HERMOSA_OSA_ID, "uvita"] as const;

export type MapView = "world" | "area" | "osa";
export type LocationOutcome = NearbyBeaches["kind"] | "denied" | "unavailable" | "timeout";

// Where the home map goes after a location check: the matched beaches, the Osa coast when nothing is
// near, and the opening world view for anything unreliable or refused.
export function locationView(outcome: LocationOutcome): MapView {
  return outcome === "match" ? "area" : outcome === "none" ? "osa" : "world";
}
