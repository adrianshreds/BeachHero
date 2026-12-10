// Which markers a beach map draws for what it shows now: shared by the home map and /map (Beach activity), so
// both group, name and hide beaches by the same rules. Pure: it works from the screen points the map reports
// (use-surf-map.ts), so the same view always gives the same markers, and tests can run it on a simulated camera.
//
// - Featured beaches (`positions`) group with each other first (clusterPins); catalogue spots (`spotPositions`)
//   then group among themselves (clusterSpots), tighter at the closest zoom, where a count can no longer split.
// - A spot too close to a featured marker would cover it: the home map leaves it out, /map adds it to that
//   marker (`nearFeatured: "merge"`), so every beach in view is in exactly one marker.
// - From NAME_ZOOM on, single markers get name labels laid out by layoutLabels, which never overlap each other,
//   a cluster or another marker's dot; when no layout is clean, every single marker stays a dot.
import { toScreen, type Camera, type Position } from "./camera.ts";
import { clusterPins } from "./cluster-pins.ts";
import { isUsable, layoutLabels, markerDotBox, type Box, type PinArea, type PinPlacement } from "./place-pins.ts";
import { ATTRIBUTION_BAND, zoomBox, ZOOM_SIDE_PADDING } from "./preview-inset.ts";
import { clusterSpots, SPOT_ZOOM } from "./surf-spots.ts";

export const NAME_ZOOM = 9;
export const MAX_ZOOM = 13;
export const MARKER_MARGIN = 28;
// The room /map keeps around its beaches when it fits them all: every point lands where a marker may go (clear
// of the edges, Google's attribution and the zoom buttons at the bottom right), so the fit shows every beach.
export const ALL_BEACHES_PADDING = () => ({
  top: MARKER_MARGIN + 8, left: MARKER_MARGIN + 8, right: ZOOM_SIDE_PADDING, bottom: ATTRIBUTION_BAND + MARKER_MARGIN + 8,
});
// A spot this close to a featured marker would cover it.
const NEAR_FEATURED = 56;

type Point = { x: number; y: number };
export type MarkerPoint = Point & { id: string };
export type MarkerCluster = Point & { ids: string[] };
export type MarkerLayout = {
  clusters: MarkerCluster[];
  singles: MarkerPoint[];
  // The name labels, when the zoom allows them (null below NAME_ZOOM); use them only when `clean`.
  named: { placed: Record<string, PinPlacement>; clean: boolean } | null;
};

export type MarkerInput = {
  size: PinArea;
  zoom: number | null;
  positions: Record<string, Point>;
  spotPositions: Record<string, Point>;
  // Label candidates, tried in order until one lays out cleanly; each lists the single markers' ids that should
  // carry their name. Ids that are not single markers are skipped.
  labels: (singles: MarkerPoint[]) => string[][];
  name: (id: string) => string | undefined;
  nearFeatured?: "drop" | "merge";
  // Spots are drawn from this zoom on (the home map's world view hides them).
  spotZoom?: number;
};

const centroid = (points: Point[]) => ({
  x: points.reduce((sum, { x }) => sum + x, 0) / points.length,
  y: points.reduce((sum, { y }) => sum + y, 0) / points.length,
});

// QA of HERO-35: a count that grew towards a spot (its middle moves with the spots merged into it), or a featured
// marker next to a group of spots, could cover a neighbouring marker. Any two markers whose 44 px targets would
// overlap become one count at the middle of all their beaches, until none do, so every beach stays in exactly one
// marker and each marker can be tapped.
const TARGET = 44;
function separate(clusters: MarkerCluster[], singles: MarkerPoint[], points: MarkerPoint[]) {
  const at = new Map(points.map((point) => [point.id, point]));
  const markers = [...clusters.map(({ ids, x, y }) => ({ ids, x, y })), ...singles.map(({ id, x, y }) => ({ ids: [id], x, y }))];
  for (let merged = true; merged;) {
    merged = false;
    for (let a = 0; a < markers.length && !merged; a++) {
      for (let b = a + 1; b < markers.length && !merged; b++) {
        if (Math.abs(markers[a].x - markers[b].x) >= TARGET || Math.abs(markers[a].y - markers[b].y) >= TARGET) continue;
        const ids = [...markers[a].ids, ...markers[b].ids];
        markers[a] = { ids, ...centroid(ids.flatMap((id) => at.get(id) ?? [])) };
        markers.splice(b, 1);
        merged = true;
      }
    }
  }
  return {
    clusters: markers.filter(({ ids }) => ids.length > 1),
    singles: markers.flatMap(({ ids: [id, ...rest], x, y }) => rest.length ? [] : [{ id, x, y }]),
  };
}

export function layoutMarkers({ size, zoom, positions, spotPositions, labels, name, nearFeatured = "drop", spotZoom = SPOT_ZOOM }: MarkerInput): MarkerLayout {
  const blocked: Box[] = [zoomBox(size)];
  const pointsInView = (points: Record<string, Point>) => Object.entries(points).flatMap(([id, point]) =>
    point.x >= MARKER_MARGIN && point.y >= MARKER_MARGIN && point.x <= size.w - MARKER_MARGIN
    && point.y <= size.h - ATTRIBUTION_BAND - MARKER_MARGIN && isUsable(point, { ...size, blocked }) ? [{ id, ...point }] : []);
  const points = zoom === null ? [] : pointsInView(positions);
  const featured = clusterPins(points, zoom ?? 0, { labelZoom: Infinity });
  let featuredSingles = points.filter(({ id }) => featured.singles.includes(id));
  let featuredClusters: MarkerCluster[] = featured.clusters;
  const featuredMarkers = [...featuredSingles, ...featuredClusters];
  const nearest = (point: Point) => {
    let best: { marker: Point; distance: number } | null = null;
    for (const marker of featuredMarkers) {
      const distance = Math.hypot(point.x - marker.x, point.y - marker.y);
      if (distance < NEAR_FEATURED && (!best || distance < best.distance)) best = { marker, distance };
    }
    return best?.marker;
  };
  const spotsInView = zoom !== null && zoom >= spotZoom ? pointsInView(spotPositions) : [];
  // Catalogue dots must not cover the featured beaches.
  const spotPoints = spotsInView.filter((point) => !nearest(point));
  if (nearFeatured === "merge") {
    const joined = new Map<Point, MarkerPoint[]>();
    for (const point of spotsInView) {
      const marker = nearest(point);
      if (marker) joined.set(marker, [...(joined.get(marker) ?? []), point]);
    }
    const grown = (marker: Point, ids: string[], members: Point[]): MarkerCluster => {
      const extra = joined.get(marker) ?? [];
      return { ids: [...ids, ...extra.map(({ id }) => id)], ...centroid([...members, ...extra]) };
    };
    featuredClusters = [
      ...featuredClusters.map((cluster) => joined.has(cluster) ? grown(cluster, cluster.ids, cluster.ids.flatMap((id) => points.find((point) => point.id === id) ?? [])) : cluster),
      ...featuredSingles.filter((single) => joined.has(single)).map((single) => grown(single, [single.id], [single])),
    ];
    featuredSingles = featuredSingles.filter((single) => !joined.has(single));
  }
  // At the closest zoom a count can no longer split, so only spots whose 44 px tap targets would overlap
  // merge there (Punta Barigona and Mal Pais, about 1 km apart, stay two markers).
  const secondary = clusterSpots(spotPoints, (zoom ?? 0) >= MAX_ZOOM ? 44 : 56);
  let clusters = [...featuredClusters, ...secondary.flatMap((marker) => marker.kind === "cluster" ? [{ ids: marker.ids, x: marker.x, y: marker.y }] : [])];
  let singles = [...featuredSingles, ...secondary.flatMap((marker) => marker.kind === "spot" ? [{ id: marker.id, x: marker.x, y: marker.y }] : [])];
  if (nearFeatured === "merge") ({ clusters, singles } = separate(clusters, singles, [...points, ...spotsInView]));
  if (zoom === null || zoom < NAME_ZOOM) return { clusters, singles, named: null };
  // QA of 539eed9: a label must not cover a neighbouring marker, or a tap on that marker opens the label's
  // beach instead. Every unlabelled single marker's dot is room no label may take.
  const layout = (ids: string[]) => {
    const candidates = singles.flatMap((point) => {
      const text = ids.includes(point.id) ? name(point.id) : undefined;
      return text ? [{ ...point, name: text }] : [];
    });
    return layoutLabels(candidates, { ...size, blocked: [...blocked,
      ...clusters.map(({ x, y }) => ({ left: x - MARKER_MARGIN, right: x + MARKER_MARGIN, top: y - MARKER_MARGIN, bottom: y + MARKER_MARGIN })),
      ...singles.filter(({ id }) => !candidates.some((candidate) => candidate.id === id)).map(markerDotBox)], margin: 8, center: true }, "left");
  };
  const tiers = labels(singles);
  let named: MarkerLayout["named"] = null;
  for (const ids of tiers) {
    named = layout(ids);
    if (named.clean) break;
  }
  return { clusters, singles, named };
}

// The markers a map of `size` would draw with `camera`, from the beaches' positions: what a fit or a move will
// show before the map gets there (tests, and the zoom that reveals a chosen beach).
export function markersAt(camera: Camera, size: PinArea, featured: Record<string, Position>, spots: Record<string, Position>,
  options: Pick<MarkerInput, "labels" | "name" | "nearFeatured" | "spotZoom">): MarkerLayout {
  const screen = (places: Record<string, Position>) =>
    Object.fromEntries(Object.entries(places).map(([id, position]) => [id, toScreen(position, camera, size)]));
  return layoutMarkers({ ...options, size, zoom: camera.zoom, positions: screen(featured), spotPositions: screen(spots) });
}

// The zoom (from `from`, at least NAME_ZOOM, at most MAX_ZOOM) at which beach `id`, centred on the map, is a
// marker of its own rather than part of a count.
export function revealZoom(id: string, size: PinArea, from: number, featured: Record<string, Position>, spots: Record<string, Position>,
  options: Pick<MarkerInput, "nearFeatured" | "spotZoom"> = {}) {
  const position = featured[id] ?? spots[id];
  const start = Math.min(MAX_ZOOM, Math.max(from, NAME_ZOOM));
  if (!position) return start;
  const zooms = [start];
  for (let zoom = Math.floor(start) + 1; zoom <= MAX_ZOOM; zoom++) zooms.push(zoom);
  return zooms.find((zoom) => markersAt({ center: position, zoom }, size, featured, spots, { ...options, labels: () => [], name: () => undefined })
    .singles.some((single) => single.id === id)) ?? MAX_ZOOM;
}
