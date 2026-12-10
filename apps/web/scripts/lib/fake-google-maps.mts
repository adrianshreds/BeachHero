// A stand-in for the Maps JavaScript API in browser tests: these checks prove what the page does with
// the map (its options, its projection of the beaches, selection, failure), not that Google draws one.
// The stand-in draws no tiles. It keeps a deterministic Web Mercator projection of the area the page fitted
// (and of every later pan or zoom) so the beach buttons land on stable, distinct screen points.
// Everything the page hands to Google is recorded in window.__maps.
import type { Page } from "playwright";

export const MAPS_URL = "https://maps.googleapis.com/**";

export type FakeMapsState = {
  options: Record<string, unknown>[];
  fits: { bounds: { north: number; south: number; east: number; west: number }; padding: unknown }[];
  pans: { lat: number; lng: number }[];
  zooms: number[];
  cameras: { center: { lat: number; lng: number }; zoom: number; map: number }[];
  setOptions: Record<string, unknown>[];
  overlays: number;
};

const SCRIPT = `
  window.__maps = { options: [], fits: [], pans: [], zooms: [], cameras: [], setOptions: [], overlays: 0 };
  class FakeOverlay {
    setMap(map) {
      if (this.map) { this.map.overlays.delete(this); this.onRemove(); window.__maps.overlays--; }
      this.map = map;
      if (map) { map.overlays.add(this); window.__maps.overlays++; this.onAdd(); queueMicrotask(() => { if (!window.__mapsNoDraw) this.draw(); }); }
    }
    getProjection() { return this.map && { fromLatLngToContainerPixel: (p) => this.map.project(p) }; }
  }
  // Web Mercator in miniature: 256px at zoom 0 for 360 degrees, with the map's center in the middle of the box.
  // A fit chooses the fractional zoom that makes the bounds fill the padded box, as Google does.
  // \`window.__mapsScale\` (see \`crowd\`) shrinks the picture at every zoom, so beaches stay crowded even closest in.
  const scale = window.__mapsScale ?? 1;
  const worldX = (lng, zoom) => (lng / 360) * 256 * scale * 2 ** zoom;
  const worldY = (lat, zoom) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * scale * 2 ** zoom; };
  class FakeMap {
    constructor(element, options) {
      this.element = element; this.overlays = new Set(); this.zoom = options.zoom; this.options = options;
      this.center = options.center;
      // Which map moved: the index of its options, so a page can tell its own moves from an earlier page's map.
      this.index = window.__maps.options.length;
      window.__maps.options.push(options);
      const inner = document.createElement("div"); inner.className = "gm-style"; element.append(inner);
      // Tests drag the picture as a visitor's finger would (the fake has no gestures of its own).
      Object.defineProperty(window, "__fakeMap", { value: this, configurable: true });
    }
    dragBy(dx, dy) {
      const { w, h } = this.size();
      this.centerAt(this.center, -dx, -dy);
      this.redraw();
      return { w, h };
    }
    size() { return { w: this.element.clientWidth || 1, h: this.element.clientHeight || 1 }; }
    fitBounds(bounds, padding) {
      window.__maps.fits.push({ bounds, padding });
      const pad = typeof padding === "number" ? { top: padding, right: padding, bottom: padding, left: padding } : padding;
      const { w, h } = this.size();
      const probe = 10;
      const spanX = worldX(bounds.east, probe) - worldX(bounds.west, probe), spanY = worldY(bounds.south, probe) - worldY(bounds.north, probe);
      const room = { w: Math.max(1, w - pad.left - pad.right), h: Math.max(1, h - pad.top - pad.bottom) };
      this.zoom = probe + Math.log2(Math.min(room.w / spanX, room.h / spanY));
      // Put the bounds' middle in the middle of the padded box: the map's center sits half the padding difference away.
      const middle = { lat: (bounds.north + bounds.south) / 2, lng: (bounds.east + bounds.west) / 2 };
      const dx = (pad.right - pad.left) / 2, dy = (pad.bottom - pad.top) / 2;
      this.centerAt(middle, dx, dy);
      this.redraw();
    }
    // The center that puts the point at (w/2 - dx, h/2 - dy) on screen.
    centerAt(at, dx, dy) {
      const x = worldX(at.lng, this.zoom) + dx, y = worldY(at.lat, this.zoom) + dy;
      const world = 256 * scale * 2 ** this.zoom;
      this.center = { lng: (x / world) * 360, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / world))) * 180 / Math.PI };
    }
    panTo(position) { window.__maps.pans.push(position); this.center = position; this.redraw(); }
    setCenter(position) { this.center = position; this.redraw(); }
    moveCamera({ center, zoom }) {
      window.__maps.cameras.push({ center, zoom, map: this.index });
      if (center) this.center = center;
      if (zoom !== undefined) this.zoom = zoom;
      this.redraw();
    }
    setOptions(options) { window.__maps.setOptions.push(options); }
    getCenter() { const { lat, lng } = this.center; return { lat: () => lat, lng: () => lng }; }
    setZoom(zoom) { window.__maps.zooms.push(zoom); this.zoom = zoom; this.redraw(); }
    getZoom() { return this.zoom; }
    project(p) {
      const { w, h } = this.size();
      return { x: w / 2 + worldX(p.lng, this.zoom) - worldX(this.center.lng, this.zoom), y: h / 2 + worldY(p.lat, this.zoom) - worldY(this.center.lat, this.zoom) };
    }
    redraw() { if (!window.__mapsNoDraw) for (const overlay of this.overlays) overlay.draw(); }
  }
  window.google = { maps: { importLibrary: async (name) => name === "maps" ? { Map: FakeMap, OverlayView: FakeOverlay } : {} } };
  window.beachheroMapsReady();
`;

// `stall: "script"` never answers the Maps script; `stall: "draw"` loads the library but never draws the map.
// `crowd`: the picture is drawn that many times smaller at every zoom, as if the beaches stood that much closer
// together, so some stay in one count even at the closest zoom (which the real coast does not need).
export async function fakeGoogle(page: Page, requests: URL[] = [], options: { stall?: "script" | "draw"; crowd?: number } = {}) {
  if (options.stall === "draw") await page.addInitScript(() => { (window as unknown as { __mapsNoDraw: boolean }).__mapsNoDraw = true; });
  if (options.crowd) await page.addInitScript((crowd) => { (window as unknown as { __mapsScale: number }).__mapsScale = 1 / crowd; }, options.crowd);
  await page.route(MAPS_URL, (route) => {
    if (options.stall === "script") return new Promise<void>(() => undefined);
    requests.push(new URL(route.request().url()));
    return route.fulfill({ contentType: "text/javascript", body: SCRIPT });
  });
}

export const mapsState = (page: Page) => page.evaluate(() => (window as unknown as { __maps: FakeMapsState }).__maps);

// A background tab: the page reports itself hidden and runs no animation frames until it is shown, as Chrome
// does for a tab that has not been switched to. Call before the first navigation.
export async function backgroundTab(page: Page) {
  await page.addInitScript(() => {
    const state = { hidden: true, queued: [] as FrameRequestCallback[] };
    Object.defineProperty(window, "__tab", { value: state });
    Object.defineProperty(document, "visibilityState", { get: () => (state.hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { get: () => state.hidden });
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      if (!state.hidden) return frame(callback);
      state.queued.push(callback);
      return state.queued.length;
    };
  });
}

/** Switches to the background tab: it becomes visible and its queued animation frames run. */
export function showTab(page: Page) {
  return page.evaluate(() => {
    const state = (window as unknown as { __tab: { hidden: boolean; queued: FrameRequestCallback[] } }).__tab;
    state.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    for (const callback of state.queued.splice(0)) requestAnimationFrame(callback);
  });
}
