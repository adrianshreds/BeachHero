// Where the home map looks: pure Web Mercator maths (256 px tiles at zoom 0), so the page decides the
// centre and zoom itself instead of trusting how Google applies fitBounds padding. (Google centred the
// fitted coast in the whole map and ignored the room kept for the preview card, which hid Pavones.)
export type Position = { lat: number; lng: number };
export type Camera = { center: Position; zoom: number };
export type Size = { w: number; h: number };
export type Padding = { top: number; right: number; bottom: number; left: number };

const TILE = 256;
const MAX_LAT = 85.05112878;

const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
// Position in world pixels at zoom 0 (0..256 on both axes).
export function project({ lat, lng }: Position) {
  const sine = Math.sin((clampLat(lat) * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * TILE, y: (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * TILE };
}
export function unproject({ x, y }: { x: number; y: number }): Position {
  const lng = (x / TILE) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILE))) * 180) / Math.PI;
  return { lat, lng: ((((lng + 180) % 360) + 360) % 360) - 180 };
}

// The band of the world with all its land but Antarctica (Svalbard and Greenland to Cape Horn).
export const WORLD_BAND = { north: 80, south: -58 };

// The opening world view: every longitude and the whole land band, both at once, as large as the map allows.
// A wide desktop map is limited by its height (the band fills it, and the Pacific beside the date line shows
// again at the far edges); a tall phone map by its width (the date line at both edges, sea above and below).
// A map that cannot show fractional zoom rounds down, so the whole world still fits. `top` and `bottom`
// are room that cards and Google's attribution cover: the band is centred in the rest.
export function worldCamera(size: Size, { top = 0, bottom = 0, fractional = true }: { top?: number; bottom?: number; fractional?: boolean } = {}): Camera {
  const visible = Math.max(1, size.h - bottom - top);
  const north = project({ lat: WORLD_BAND.north, lng: 0 }).y, south = project({ lat: WORLD_BAND.south, lng: 0 }).y;
  const exact = Math.max(0, Math.min(Math.log2(Math.max(1, size.w) / TILE), Math.log2(visible / (south - north))));
  const zoom = fractional ? exact : Math.floor(exact + 1e-9);
  const scale = 2 ** zoom;
  const centreY = ((north + south) / 2) * scale + (bottom - top) / 2;
  return { zoom, center: unproject({ x: TILE / 2, y: Math.max(0, Math.min(TILE * scale, centreY)) / scale }) };
}

// The camera that shows every point inside the padded part of the map, centred in it, as close as
// `maxZoom` allows. A map without fractional zoom rounds down, so the points still fit.
export function fitCamera(points: Position[], size: Size, padding: Padding,
  { maxZoom = 13, minZoom = 0, fractional = true }: { maxZoom?: number; minZoom?: number; fractional?: boolean } = {}): Camera | null {
  if (points.length === 0) return null;
  const projected = points.map(project);
  const xs = projected.map(({ x }) => x), ys = projected.map(({ y }) => y);
  const span = { x: Math.max(...xs) - Math.min(...xs), y: Math.max(...ys) - Math.min(...ys) };
  const room = { w: Math.max(1, size.w - padding.left - padding.right), h: Math.max(1, size.h - padding.top - padding.bottom) };
  const fit = Math.min(span.x > 0 ? Math.log2(room.w / span.x) : Infinity, span.y > 0 ? Math.log2(room.h / span.y) : Infinity);
  let zoom = Math.max(minZoom, Math.min(maxZoom, fit));
  if (!fractional) zoom = Math.max(Math.ceil(minZoom), Math.floor(zoom + 1e-9));
  const scale = 2 ** zoom;
  // The middle of the points sits in the middle of the padded box.
  const middle = { x: (Math.max(...xs) + Math.min(...xs)) / 2 * scale, y: (Math.max(...ys) + Math.min(...ys)) / 2 * scale };
  const centre = { x: middle.x + (padding.right - padding.left) / 2, y: middle.y + (padding.bottom - padding.top) / 2 };
  return { zoom, center: unproject({ x: centre.x / scale, y: centre.y / scale }) };
}

// Where a position lands on a map of `size` showing `camera`, in container pixels.
export function toScreen(position: Position, camera: Camera, size: Size) {
  const scale = 2 ** camera.zoom;
  const world = TILE * scale;
  const p = project(position), c = project(camera.center);
  let dx = (p.x - c.x) * scale;
  // The nearest copy of the point (the map wraps at the date line).
  if (dx > world / 2) dx -= world;
  if (dx < -world / 2) dx += world;
  return { x: size.w / 2 + dx, y: size.h / 2 + (p.y - c.y) * scale };
}

// A step of a camera flight: zoom and centre move together with an ease-out, `t` from 0 to 1.
export function between(from: Camera, to: Camera, t: number): Camera {
  const eased = 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;
  const a = project(from.center), b = project(to.center);
  let dx = b.x - a.x;
  if (dx > TILE / 2) dx -= TILE;
  if (dx < -TILE / 2) dx += TILE;
  return {
    zoom: from.zoom + (to.zoom - from.zoom) * eased,
    center: unproject({ x: a.x + dx * eased, y: a.y + (b.y - a.y) * eased }),
  };
}
