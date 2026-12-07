// A stand-in for the Maps JavaScript API in browser tests: these checks prove what the page does with
// the map (its options, its projection of the beaches, selection, failure), not that Google draws one.
// The stand-in draws no tiles. It keeps a deterministic linear projection of the area the page fitted
// (and of every later pan or zoom) so the beach buttons land on stable, distinct screen points.
// Everything the page hands to Google is recorded in window.__maps.
import type { Page } from "playwright";

export const MAPS_URL = "https://maps.googleapis.com/**";

export type FakeMapsState = {
  options: Record<string, unknown>[];
  fits: { bounds: { north: number; south: number; east: number; west: number }; padding: unknown }[];
  pans: { lat: number; lng: number }[];
  zooms: number[];
  overlays: number;
};

const SCRIPT = `
  window.__maps = { options: [], fits: [], pans: [], zooms: [], overlays: 0 };
  class FakeOverlay {
    setMap(map) {
      if (this.map) { this.map.overlays.delete(this); this.onRemove(); window.__maps.overlays--; }
      this.map = map;
      if (map) { map.overlays.add(this); window.__maps.overlays++; this.onAdd(); queueMicrotask(() => this.draw()); }
    }
    getProjection() { return this.map && { fromLatLngToContainerPixel: (p) => this.map.project(p) }; }
  }
  class FakeMap {
    constructor(element, options) {
      this.element = element; this.overlays = new Set(); this.zoom = options.zoom; this.options = options;
      this.view = null; this.center = options.center; this.base = options.zoom;
      window.__maps.options.push(options);
      const inner = document.createElement("div"); inner.className = "gm-style"; element.append(inner);
    }
    size() { return { w: this.element.clientWidth || 1, h: this.element.clientHeight || 1 }; }
    fitBounds(bounds, padding) {
      window.__maps.fits.push({ bounds, padding });
      this.view = { bounds, padding: typeof padding === "number" ? { top: padding, right: padding, bottom: padding, left: padding } : padding };
      this.zoom = this.base; this.center = null; this.redraw();
    }
    panTo(position) { window.__maps.pans.push(position); this.center = position; this.redraw(); }
    setZoom(zoom) { window.__maps.zooms.push(zoom); this.zoom = zoom; this.redraw(); }
    getZoom() { return this.zoom; }
    project(p) {
      const { w, h } = this.size(); const { bounds, padding: pad } = this.view;
      const k = Math.min((w - pad.left - pad.right) / (bounds.east - bounds.west), (h - pad.top - pad.bottom) / (bounds.north - bounds.south));
      const scale = k * 2 ** (this.zoom - this.base);
      const fit = (q) => ({ x: pad.left + (q.lng - bounds.west) * k + ((w - pad.left - pad.right) - (bounds.east - bounds.west) * k) / 2,
        y: pad.top + (bounds.north - q.lat) * k + ((h - pad.top - pad.bottom) - (bounds.north - bounds.south) * k) / 2 });
      if (!this.center) return fit(p);
      const c = fit(this.center);
      return { x: w / 2 + (fit(p).x - c.x) * 2 ** (this.zoom - this.base), y: h / 2 + (fit(p).y - c.y) * 2 ** (this.zoom - this.base) };
    }
    redraw() { for (const overlay of this.overlays) overlay.draw(); }
  }
  window.google = { maps: { importLibrary: async (name) => name === "maps" ? { Map: FakeMap, OverlayView: FakeOverlay } : {} } };
  window.beachheroMapsReady();
`;

export async function fakeGoogle(page: Page, requests: URL[] = []) {
  await page.route(MAPS_URL, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ contentType: "text/javascript", body: SCRIPT });
  });
}

export const mapsState = (page: Page) => page.evaluate(() => (window as unknown as { __maps: FakeMapsState }).__maps);
