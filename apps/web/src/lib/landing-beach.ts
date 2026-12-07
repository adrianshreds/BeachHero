import type { Fix } from "./beach-detect";

export const NEARBY_DISTANCE_METRES = 50_000;
export const MAX_NEARBY_ACCURACY_METRES = 25_000;

// North to south, including the two close pins on the central Pacific coast.
export const LANDING_BEACH_IDS = ["tamarindo", "santa-teresa", "dominical", "uvita", "pavones"] as const;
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

// Only the selected public beach ID survives the call. No location is retained.
export function nearestLandingBeach({ latitude, longitude, accuracy }: Fix, beaches: readonly Candidate[]): Nearby {
  if (![latitude, longitude, accuracy].every(Number.isFinite) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180 ||
      accuracy < 0 || accuracy > MAX_NEARBY_ACCURACY_METRES) return { kind: "imprecise" };

  let closest: { beachId: string; distance: number } | undefined;
  for (const { id, position } of beaches) {
    const distance = distanceMetres(latitude, longitude, position);
    if (distance > NEARBY_DISTANCE_METRES) continue;
    if (!closest || distance < closest.distance || (distance === closest.distance && id < closest.beachId)) {
      closest = { beachId: id, distance };
    }
  }
  return closest ? { kind: "match", beachId: closest.beachId } : { kind: "none" };
}
