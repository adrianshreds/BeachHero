// Runs in the browser. The position passed in is compared here and discarded:
// it is never sent, stored or logged.
import type { BeachPlace, Point } from "./beach-geography";

// Pilot boundary: within this distance of the mapped outline.
export const BOUNDARY_METRES = 150;
// Fixes less precise than this are not used at all.
export const MAX_ACCURACY_METRES = 100;

export type Fix = { latitude: number; longitude: number; accuracy: number };

export type Detection =
  | { kind: "match"; beachId: string }
  | { kind: "imprecise" }
  | { kind: "overlap" }
  | { kind: "none" };

// Metres from a point to an outline, zero inside it. A flat local projection is
// accurate to well under a metre over a few kilometres.
export function metresFromOutline(latitude: number, longitude: number, outline: readonly Point[]) {
  const east = 111_320 * Math.cos((latitude * Math.PI) / 180);
  const points = outline.map(([lat, lng]) => [(lng - longitude) * east, (lat - latitude) * 110_570] as const);
  let inside = false;
  let nearest = Number.POSITIVE_INFINITY;
  points.forEach(([x1, y1], index) => {
    const [x2, y2] = points[(index + 1) % points.length];
    if (y1 > 0 !== y2 > 0 && x1 - (y1 * (x2 - x1)) / (y2 - y1) > 0) inside = !inside;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const along = dx || dy ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / (dx * dx + dy * dy))) : 0;
    nearest = Math.min(nearest, Math.hypot(x1 + along * dx, y1 + along * dy));
  });
  return inside ? 0 : nearest;
}

// Conservative: the whole accuracy circle must fit one boundary, and it must
// not even touch another.
export function detectBeach(fix: Fix, places: Record<string, BeachPlace>): Detection {
  const { latitude, longitude, accuracy } = fix;
  if (![latitude, longitude, accuracy].every(Number.isFinite) || accuracy < 0 || accuracy > MAX_ACCURACY_METRES) {
    return { kind: "imprecise" };
  }
  const near = Object.entries(places).flatMap(([beachId, { outline }]) => {
    if (!outline) return [];
    const distance = metresFromOutline(latitude, longitude, outline);
    return distance - accuracy <= BOUNDARY_METRES ? [{ beachId, certain: distance + accuracy <= BOUNDARY_METRES }] : [];
  });
  if (near.length > 1) return { kind: "overlap" };
  if (!near.length) return { kind: "none" };
  return near[0].certain ? { kind: "match", beachId: near[0].beachId } : { kind: "imprecise" };
}
