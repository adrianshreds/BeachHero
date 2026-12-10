// Surf spots from the catalogue (src/data/surf-spots, ODbL, see its README), under the labels on the list
// BeachHero was given, placed with OpenStreetMap. Each is also a BeachHero beach under the same id and name
// (20261215000000_catalogue_beaches.sql), so it takes clips like the five pilot beaches, and check-ins on /map
// (20261219000000_all_beaches_check_in.sql). The home map draws them
// as smaller markers under the pilot beaches' labels, and the List view names them all. Their positions are
// bundled with the page, so showing them sends nothing anywhere.
import catalogue from "../../data/surf-spots/cr-pacific.json" with { type: "json" };

// geonames: the spot was placed from a GeoNames point (CC BY 4.0), which the spot's preview credits.
// precision: how close the marker is to the break, which the preview says: at the named point, river mouth or
// structure (feature), somewhere on the named beach (beach), or near the named place, break not confirmed (approximate).
// country: set only for the one listed spot across the border (Punta Burica, in Panama), whose area and province are
// Panamanian; the page then names the country. Every other spot is in Costa Rica.
export type SpotPrecision = "feature" | "beach" | "approximate";
export type SurfSpot = { id: string; name: string; area: string; province: string; position: { lat: number; lng: number };
  precision: SpotPrecision; geonames?: string; country?: "PA" };

// Where the page offers the catalogue file itself (ODbL 1.0 section 4.6), and its exact text: the bundled
// file is written with one-space indents and no final newline, so this gives back the same bytes.
export const SURF_SPOT_CATALOGUE_URL = "/data/surf-spots/cr-pacific.json";
export const surfSpotCatalogueText = () => JSON.stringify(catalogue, null, 1);

export const SURF_SPOTS: SurfSpot[] = catalogue.spots.map((spot) => {
  const { id, name, area, province, lat, lng, precision, geonames } = spot;
  const country = "country" in spot ? spot.country : undefined;
  if (country !== undefined && country !== "PA") throw new Error(`surf spot ${id}: unexpected country ${country}`);
  return { id, name, area, province, position: { lat, lng }, precision: precision as SpotPrecision,
    ...(geonames && { geonames: geonames.url }), ...(country && { country }) };
});

// From this zoom on (the coast, where clip beaches get their own labels) the spots appear.
export const SPOT_ZOOM = 6;
// Markers closer than this, in pixels, are drawn as one count (a 44 px target each).
export const SPOT_CLUSTER_DISTANCE = 48;

export type SpotPoint = { id: string; x: number; y: number };
export type SpotMarker = { kind: "spot"; id: string; x: number; y: number } | { kind: "cluster"; ids: string[]; x: number; y: number };

// Groups the spots on screen: each joins the first group whose middle is near enough, in catalogue order,
// so the same view always gives the same markers. Every spot is in exactly one marker.
export function clusterSpots(points: SpotPoint[], distance = SPOT_CLUSTER_DISTANCE): SpotMarker[] {
  const groups: { members: SpotPoint[]; x: number; y: number }[] = [];
  for (const point of points) {
    const near = groups.find((group) => Math.hypot(group.x - point.x, group.y - point.y) < distance);
    if (!near) { groups.push({ members: [point], x: point.x, y: point.y }); continue; }
    near.members.push(point);
    near.x = near.members.reduce((sum, { x }) => sum + x, 0) / near.members.length;
    near.y = near.members.reduce((sum, { y }) => sum + y, 0) / near.members.length;
  }
  return groups.map(({ members, x, y }) => members.length === 1
    ? { kind: "spot", ...members[0] }
    : { kind: "cluster", ids: members.map(({ id }) => id), x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
}
