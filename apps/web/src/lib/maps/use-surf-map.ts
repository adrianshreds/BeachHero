"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "@/lib/i18n/client";
import { abandonGoogleMaps, loadGoogleMaps, LOAD_TIMEOUT, type Bounds, type GoogleMapInstance, type MapProjection, type Position } from "./google-maps";
import { centerFor, fitPadding, NO_INSET, SURF_MAP_BOUNDS, SURF_MAP_STYLE, type Inset } from "./surf-style";
import type { PinArea } from "./place-pins";
import { between, fitCamera, project, unproject, worldCamera, type Camera, type Padding } from "./camera";
import { ZOOM_SIDE_PADDING } from "./preview-inset";

export type SurfPin = { id: string; position: Position };
export type Point = { x: number; y: number };
// "off": no key. "loading": the script or tiles are not ready. "failed": blocked, refused or timed out.
export type MapStatus = "off" | "loading" | "ready" | "failed";

const NEAR_ZOOM = 10;
// google.maps.ControlPosition.TOP_LEFT and RIGHT_BOTTOM
const TOP_LEFT = 1;
const RIGHT_BOTTOM = 9;

function boundsOf(pins: SurfPin[]): Bounds {
  const lat = pins.map(({ position }) => position.lat);
  const lng = pins.map(({ position }) => position.lng);
  return { north: Math.max(...lat), south: Math.min(...lat), east: Math.max(...lng), west: Math.min(...lng) };
}

// What the home map frames: the whole world, or a set of beaches (as close as `maxZoom`).
export type MapArea = { kind: "world" } | { kind: "beaches"; ids: string[]; maxZoom: number };
// "fly" animates (unless the visitor asked for less motion); "jump" goes straight there.
export type Motion = "fly" | "jump";

// `bottom`: how much of the map's foot the page covers now, asked again whenever the map is re-measured.
type Clear = { bottom?: () => number };
type Controls = { panTo(id: string): void; zoomTo(id: string): void; reset(): void; show(area: MapArea, motion: Motion): void; refresh(): void; nudge(dx: number, dy: number): void; zoomAt(position: Position, zoom: number, clear?: Clear): void };
const NO_CONTROLS: Controls = { panTo: () => undefined, zoomTo: () => undefined, reset: () => undefined, show: () => undefined, refresh: () => undefined, nudge: () => undefined, zoomAt: () => undefined };
const FLIGHT_MS = 1_000;
// The whole world, for the home map. Not strict: a narrow phone shows the world once with sea above and below.
const WORLD_BOUNDS = { north: 85, south: -85, west: -180, east: 180 };

// On touchscreens, one finger scrolls the page and two move the map.
// With a mouse, the wheel zooms when the pointer is over the map.
function gestures() {
  const touch = window.matchMedia("(pointer: coarse)").matches || !window.matchMedia("(hover: hover)").matches;
  return { gestureHandling: touch ? "cooperative" : "greedy" };
}

// A Google map restricted to the Costa Rica Pacific coast, with the surf beaches as the
// only places on it. Google receives the public beach coordinates and the area on screen
// and nothing else: a visitor's own location is never given to the map.
//
// The pins are not Google markers: the page draws them as ordinary buttons and this hook
// reports where each one is on screen (the map's own projection), so they keep their
// accessible names, focus ring and Coastal styling, and work with the styled raster map.
//
// `inset` says how much of the map, in pixels for a given map width, the page covers with something
// of its own (the beach preview). The whole coast is fitted into the rest, a chosen beach is centred
// in the rest, and the zoom buttons move to the left so the cover never hides them.
//
// `world` (the home page) opens on the whole world instead of the coast, lets the visitor go anywhere,
// and frames areas with `show`. Without it (the /map page) nothing changes: coast-fitted and restricted.
//
// `spots` (optional, a fixed list) are other places drawn by the page, such as surf beaches with no clips:
// they are only projected (`spotPositions`), never framed, fitted or merged with the pins.
//
// Without `world`, `minZoom` is how far out the visitor may zoom (7 unless set), and `padding` (for a map width)
// replaces the room fitPadding keeps around the pins when the map fits them all.
export function useSurfMap({ apiKey, pins, inset, world = false, spots = [], minZoom = 7, padding }: {
  apiKey: string | null; pins: SurfPin[]; inset?: (width: number) => Inset; world?: boolean; spots?: SurfPin[];
  minZoom?: number; padding?: (width: number) => Padding;
}) {
  const spotList = useRef(spots);
  spotList.current = spots;
  const coverage = useRef(inset);
  coverage.current = inset;
  const fitRoom = useRef(padding);
  fitRoom.current = padding;
  // The Maps script takes its language on its first load. The page's labels may change
  // later without rebuilding the map.
  const [scriptLocale] = useState(useLocale());
  const container = useRef<HTMLDivElement>(null);
  const controls = useRef<Controls>(NO_CONTROLS);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [spotPositions, setSpotPositions] = useState<Record<string, Point>>({});
  const [size, setSize] = useState<PinArea>({ w: 0, h: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [moving, setMoving] = useState(false);

  // Only the ids and positions matter to the map, not the rest of what a page knows about a beach.
  const places = JSON.stringify(pins.map(({ id, position }) => ({ id, position })));
  useEffect(() => {
    if (!apiKey) return;
    let cancelled = false;
    let frame = 0;
    let projector: { setMap(map: GoogleMapInstance | null): void } | null = null;
    let observer: ResizeObserver | null = null;
    let flight = 0;
    let stopInterrupts = () => {};
    const list = JSON.parse(places) as SurfPin[];
    const zoomLeft = Boolean(coverage.current);
    const covered = () => coverage.current?.(container.current?.clientWidth ?? 1000) ?? NO_INSET;
    const load = loadGoogleMaps(apiKey, scriptLocale, () => setState("failed"));
    // The script, the library and the first draw share one deadline. A stall shows the list, never a spinner.
    // The clock runs only while the page is visible: a hidden tab runs no animation frames, so the first
    // draw cannot happen there, and a visitor who switches to the tab later has the full time.
    let remaining = LOAD_TIMEOUT;
    let startedAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      abandonGoogleMaps();
      if (!cancelled) setState((current) => current === "ready" ? current : "failed");
    };
    const run = () => {
      if (document.visibilityState !== "visible" || timer !== undefined || remaining <= 0) return;
      startedAt = Date.now();
      timer = setTimeout(expire, remaining);
    };
    const pause = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      remaining -= Date.now() - startedAt;
    };
    const visibility = () => (document.visibilityState === "visible" ? run() : pause());
    const stopDeadline = () => {
      pause();
      remaining = 0;
      document.removeEventListener("visibilitychange", visibility);
    };
    document.addEventListener("visibilitychange", visibility);
    run();
    load.libraries.then(({ Map: GoogleMap, OverlayView }) => {
      if (cancelled || !container.current || list.length === 0) return;
      const element = container.current;
      const boxSize = () => ({ w: element.clientWidth || 1, h: element.clientHeight || 1 });
      const opening = world ? worldCamera(boxSize(), { top: covered().top, bottom: covered().bottom }) : null;
      const map = new GoogleMap(element, world && opening ? {
        center: opening.center, zoom: opening.zoom, minZoom: opening.zoom, maxZoom: 13,
        isFractionalZoomEnabled: true, styles: SURF_MAP_STYLE, backgroundColor: "#bfe9e5",
        restriction: { latLngBounds: WORLD_BOUNDS, strictBounds: false },
        // 44 px zoom buttons at the bottom right, clear of the cards along the top.
        disableDefaultUI: true, zoomControl: true, controlSize: 44, zoomControlOptions: { position: RIGHT_BOTTOM },
        ...gestures(), clickableIcons: false,
      } : {
        center: list[0].position, zoom: 8, minZoom, maxZoom: 13,
        styles: SURF_MAP_STYLE, backgroundColor: "#bfe9e5",
        restriction: { latLngBounds: SURF_MAP_BOUNDS, strictBounds: false },
        disableDefaultUI: true, zoomControl: true, ...(zoomLeft ? { zoomControlOptions: { position: TOP_LEFT } } : {}),
        gestureHandling: "cooperative", clickableIcons: false,
      });
      // A raster map that ignores fractional zoom reports a whole number: then views round instead.
      const fractional = !world || !opening || Number.isInteger(opening.zoom) || !Number.isInteger(map.getZoom() ?? 0);
      const fitAll = () => {
        const width = container.current?.clientWidth ?? 1000;
        map.fitBounds(boundsOf(list), fitRoom.current?.(width) ?? fitPadding(width, covered(), zoomLeft ? "left" : "right"));
      };
      let zoomed = false;
      // A place the page centred clear of its cards (`zoomAt(…, clear)`): kept there while the cards settle
      // (a phone's top card is measured after the map shows), until the visitor or the page moves the map.
      let held: { position: Position; zoom: number; clear: Clear } | null = null;

      // The home map's own camera (see camera.ts): what it frames now, and how it gets there.
      let area: MapArea = { kind: "world" };
      const cameraFor = (target: MapArea): Camera | null => {
        if (target.kind === "world") return worldCamera(boxSize(), { top: covered().top, bottom: covered().bottom, fractional });
        const points = target.ids.flatMap((id) => list.find((pin) => pin.id === id)?.position ?? []);
        const padding = fitPadding(boxSize().w, covered(), "right");
        // Clear of the zoom buttons along the right edge as well.
        padding.right = Math.max(padding.right, ZOOM_SIDE_PADDING);
        return fitCamera(points, boxSize(), padding, { maxZoom: target.maxZoom, fractional });
      };
      // The zoom the page itself last set: a zoom above it in the world view is the visitor's.
      let placedZoom = opening?.zoom ?? 0;
      const place = (camera: Camera) => {
        placedZoom = camera.zoom;
        if (map.moveCamera) map.moveCamera({ center: camera.center, zoom: camera.zoom });
        else { map.setZoom(camera.zoom); map.setCenter(camera.center); }
      };
      const current = (): Camera | null => {
        const z = map.getZoom();
        const c = (map as unknown as { getCenter?: () => { lat(): number; lng(): number } | undefined }).getCenter?.();
        return z === undefined || !c ? null : { zoom: z, center: { lat: c.lat(), lng: c.lng() } };
      };
      const show = (target: MapArea, motion: Motion) => {
        held = null;
        area = target;
        zoomed = false;
        cancelAnimationFrame(flight);
        flight = 0;
        const camera = cameraFor(target);
        if (!camera) return;
        if (target.kind === "world") map.setOptions({ minZoom: camera.zoom });
        const from = current();
        const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (motion === "jump" || calm || !from) { setMoving(false); place(camera); return; }
        // Labels wait for the end of the flight, so nothing slides under the pointer on the way.
        setMoving(true);
        const start = performance.now();
        const step = (now: number) => {
          // Hidden on the way (the List view): no further camera moves. `area` keeps the destination, which
          // the map takes at once when it is shown again (see measure).
          if (!container.current?.clientWidth || !container.current.clientHeight) { flight = 0; setMoving(false); return; }
          const t = Math.min(1, (now - start) / FLIGHT_MS);
          place(t < 1 ? between(from, camera, t) : camera);
          if (t < 1) flight = requestAnimationFrame(step);
          else { flight = 0; setMoving(false); }
        };
        flight = requestAnimationFrame(step);
      };
      // A press or a wheel on the map during a flight stops it where it is: the visitor's own pan or zoom wins,
      // and no later frame of the flight moves the map from under their finger.
      const interrupt = () => {
        held = null;
        if (!flight) return;
        cancelAnimationFrame(flight);
        flight = 0;
        setMoving(false);
      };
      element.addEventListener("pointerdown", interrupt, { capture: true, passive: true });
      element.addEventListener("wheel", interrupt, { capture: true, passive: true });
      stopInterrupts = () => {
        element.removeEventListener("pointerdown", interrupt, true);
        element.removeEventListener("wheel", interrupt, true);
      };

      let latest: MapProjection | null | undefined;
      const publish = () => {
        frame = 0;
        if (!latest) return;
        // The first projection means the map is drawn and the beaches can be placed.
        stopDeadline();
        setState((current) => current === "failed" ? current : "ready");
        const level = map.getZoom();
        if (level !== undefined) setZoom(Math.round(level * 100) / 100);
        const next: Record<string, Point> = {};
        for (const { id, position } of list) {
          const point = latest.fromLatLngToContainerPixel(position);
          if (point) next[id] = { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 };
        }
        const same = (a: Record<string, Point>, b: Record<string, Point>) => Object.keys(a).length === Object.keys(b).length
          && Object.entries(a).every(([id, point]) => b[id]?.x === point.x && b[id]?.y === point.y);
        setPositions((current) => same(next, current) ? current : next);
        const spotsNext: Record<string, Point> = {};
        for (const { id, position } of spotList.current) {
          const point = latest.fromLatLngToContainerPixel(position);
          if (point) spotsNext[id] = { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 };
        }
        setSpotPositions((current) => same(spotsNext, current) ? current : spotsNext);
      };
      class Projector extends OverlayView {
        onAdd() {}
        onRemove() {}
        draw() {
          latest = this.getProjection();
          if (!frame) frame = requestAnimationFrame(publish);
        }
      }
      projector = new Projector();
      projector.setMap(map);
      if (!world) fitAll();

      const at = (id: string) => list.find((pin) => pin.id === id)?.position;
      // The center that puts `position` in the middle of the part of the map the cards leave uncovered.
      const clearOf = (position: Position, level: number, clear: Clear) => {
        const { top = 0, right } = covered();
        const bottom = Math.max(covered().bottom, clear.bottom?.() ?? 0);
        const scale = 2 ** level;
        const point = project(position);
        return unproject({ x: point.x + right / 2 / scale, y: point.y - (top - bottom) / 2 / scale });
      };
      controls.current = {
        panTo: (id) => { const position = at(id); if (position) map.panTo(position); },
        zoomTo: (id) => {
          const position = at(id);
          if (!position) return;
          zoomed = true;
          held = null;
          const zoom = Math.max(map.getZoom() ?? 0, NEAR_ZOOM);
          map.setZoom(zoom);
          map.panTo(centerFor(position, zoom, covered()));
        },
        reset: () => { zoomed = false; held = null; if (world) show(area, "jump"); else fitAll(); },
        // Closer in on a place that is not a pin (a group of spots), as the visitor's own zoom would be.
        // `clear`: the place goes in the middle of the part of the map the page's cards leave uncovered (and
        // above `bottom` px, a card the page shows over the map's foot), and stays there while they change.
        zoomAt: (position, zoom, clear) => {
          cancelAnimationFrame(flight);
          flight = 0;
          setMoving(false);
          zoomed = true;
          const level = Math.min(13, zoom);
          held = clear ? { position, zoom: level, clear } : null;
          place({ center: clear ? clearOf(position, level, clear) : position, zoom: level });
        },
        show,
        refresh: () => undefined,
        // Moves the picture right (dx > 0) and down (dy > 0) by that many pixels at once, at the same zoom: an
        // open player with no room beside its beach makes some. What the map frames stays the same for a resize.
        nudge: (dx, dy) => {
          const from = current();
          if (!from || (!dx && !dy)) return;
          const scale = 2 ** from.zoom;
          const middle = project(from.center);
          cancelAnimationFrame(flight);
          flight = 0;
          held = null;
          place({ zoom: from.zoom, center: unproject({ x: middle.x - dx / scale, y: middle.y - dy / scale }) });
        },
      };
      // A new size (rotating a phone, resizing a window) keeps the whole coast in view.
      const measure = () => {
        const element = container.current;
        if (element) {
          const { right, bottom, top } = covered();
          setSize((current) => current.w === element.clientWidth && current.h === element.clientHeight && current.right === right
            && current.bottom === bottom && current.top === top
            ? current : { w: element.clientWidth, h: element.clientHeight, right, bottom, top });
        }
        if (zoomed) {
          // Still where the page put it: centred again in the room the cards now leave.
          if (held && element?.clientWidth && element.clientHeight) {
            const center = clearOf(held.position, held.zoom, held.clear);
            const now = current();
            if (!now || Math.abs(now.center.lat - center.lat) > 1e-9 || Math.abs(now.center.lng - center.lng) > 1e-9) place({ center, zoom: held.zoom });
          }
          return;
        }
        // A hidden map (the List view) is not moved, and a flight under way stops: it is placed again, at the
        // destination, when it is shown and has a size.
        if (!element?.clientWidth || !element.clientHeight) {
          if (flight) { cancelAnimationFrame(flight); flight = 0; setMoving(false); }
          return;
        }
        if (!world) fitAll();
        else {
          const camera = cameraFor(area);
          if (!camera) return;
          if (area.kind === "world") map.setOptions({ minZoom: camera.zoom });
          // A visitor who zoomed in from the world view keeps their view (the home page widens the map then).
          const now = current();
          if (area.kind === "world" && now && now.zoom > placedZoom + 0.01) return;
          // Already there (the view that resized the frame placed it): no second move.
          if (now && Math.abs(now.zoom - camera.zoom) < 1e-6 && Math.abs(now.center.lat - camera.center.lat) < 1e-9
            && Math.abs(now.center.lng - camera.center.lng) < 1e-9) return;
          cancelAnimationFrame(flight);
          flight = 0;
          setMoving(false);
          place(camera);
        }
      };
      controls.current.refresh = measure;
      observer = new ResizeObserver(measure);
      observer.observe(container.current);
    }).catch(() => {
      if (!cancelled) setState("failed");
    });
    return () => {
      cancelled = true;
      stopDeadline();
      load.release();
      controls.current = NO_CONTROLS;
      cancelAnimationFrame(frame);
      cancelAnimationFrame(flight);
      stopInterrupts();
      observer?.disconnect();
      projector?.setMap(null);
    };
  }, [apiKey, places, scriptLocale, world, minZoom]);

  const show = useCallback((area: MapArea, motion: Motion) => controls.current.show(area, motion), []);
  // The page changed the room its cards cover: measure again and re-frame the current area.
  const refresh = useCallback(() => controls.current.refresh(), []);
  const nudge = useCallback((dx: number, dy: number) => controls.current.nudge(dx, dy), []);
  const status: MapStatus = !apiKey ? "off" : state;
  const zoomAt = useCallback((position: Position, zoom: number, clear?: Clear) => controls.current.zoomAt(position, zoom, clear), []);
  return {
    container, status, positions, spotPositions, size, zoom, moving,
    zoomAt,
    show, refresh,
    panTo: (id: string) => controls.current.panTo(id),
    zoomTo: (id: string) => controls.current.zoomTo(id),
    reset: () => controls.current.reset(),
    nudge,
  };
}
