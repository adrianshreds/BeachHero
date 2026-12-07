"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/lib/i18n/client";
import { abandonGoogleMaps, loadGoogleMaps, LOAD_TIMEOUT, type Bounds, type GoogleMapInstance, type MapProjection, type Position } from "./google-maps";
import { centerFor, fitPadding, NO_INSET, SURF_MAP_BOUNDS, SURF_MAP_STYLE, type Inset } from "./surf-style";
import type { PinArea } from "./place-pins";

export type SurfPin = { id: string; position: Position };
export type Point = { x: number; y: number };
// "off": no key. "loading": the script or tiles are not ready. "failed": blocked, refused or timed out.
export type MapStatus = "off" | "loading" | "ready" | "failed";

const NEAR_ZOOM = 10;
// google.maps.ControlPosition.TOP_LEFT
const TOP_LEFT = 1;

function boundsOf(pins: SurfPin[]): Bounds {
  const lat = pins.map(({ position }) => position.lat);
  const lng = pins.map(({ position }) => position.lng);
  return { north: Math.max(...lat), south: Math.min(...lat), east: Math.max(...lng), west: Math.min(...lng) };
}

type Controls = { panTo(id: string): void; zoomTo(id: string): void; reset(): void };
const NO_CONTROLS: Controls = { panTo: () => undefined, zoomTo: () => undefined, reset: () => undefined };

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
export function useSurfMap({ apiKey, pins, inset }: { apiKey: string | null; pins: SurfPin[]; inset?: (width: number) => Inset }) {
  const coverage = useRef(inset);
  coverage.current = inset;
  // The Maps script takes its language on its first load. The page's labels may change
  // later without rebuilding the map.
  const [scriptLocale] = useState(useLocale());
  const container = useRef<HTMLDivElement>(null);
  const controls = useRef<Controls>(NO_CONTROLS);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const [size, setSize] = useState<PinArea>({ w: 0, h: 0 });

  // Only the ids and positions matter to the map, not the rest of what a page knows about a beach.
  const places = JSON.stringify(pins.map(({ id, position }) => ({ id, position })));
  useEffect(() => {
    if (!apiKey) return;
    let cancelled = false;
    let frame = 0;
    let projector: { setMap(map: GoogleMapInstance | null): void } | null = null;
    let observer: ResizeObserver | null = null;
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
      const map = new GoogleMap(container.current, {
        center: list[0].position, zoom: 8, minZoom: 7, maxZoom: 13,
        styles: SURF_MAP_STYLE, backgroundColor: "#bfe9e5",
        restriction: { latLngBounds: SURF_MAP_BOUNDS, strictBounds: false },
        disableDefaultUI: true, zoomControl: true, ...(zoomLeft ? { zoomControlOptions: { position: TOP_LEFT } } : {}),
        gestureHandling: "cooperative", clickableIcons: false,
      });
      const fitAll = () => map.fitBounds(boundsOf(list), fitPadding(container.current?.clientWidth ?? 1000, covered(), zoomLeft ? "left" : "right"));
      let zoomed = false;

      let latest: MapProjection | null | undefined;
      const publish = () => {
        frame = 0;
        if (!latest) return;
        // The first projection means the map is drawn and the beaches can be placed.
        stopDeadline();
        setState((current) => current === "failed" ? current : "ready");
        const next: Record<string, Point> = {};
        for (const { id, position } of list) {
          const point = latest.fromLatLngToContainerPixel(position);
          if (point) next[id] = { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 };
        }
        setPositions((current) => {
          const same = Object.keys(next).length === Object.keys(current).length
            && Object.entries(next).every(([id, point]) => current[id]?.x === point.x && current[id]?.y === point.y);
          return same ? current : next;
        });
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
      fitAll();

      const at = (id: string) => list.find((pin) => pin.id === id)?.position;
      controls.current = {
        panTo: (id) => { const position = at(id); if (position) map.panTo(position); },
        zoomTo: (id) => {
          const position = at(id);
          if (!position) return;
          zoomed = true;
          const zoom = Math.max(map.getZoom() ?? 0, NEAR_ZOOM);
          map.setZoom(zoom);
          map.panTo(centerFor(position, zoom, covered()));
        },
        reset: () => { zoomed = false; fitAll(); },
      };
      // A new size (rotating a phone, resizing a window) keeps the whole coast in view.
      observer = new ResizeObserver(() => {
        const element = container.current;
        if (element) {
          const { right, bottom } = covered();
          setSize((current) => current.w === element.clientWidth && current.h === element.clientHeight && current.right === right && current.bottom === bottom
            ? current : { w: element.clientWidth, h: element.clientHeight, right, bottom });
        }
        if (!zoomed) fitAll();
      });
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
      observer?.disconnect();
      projector?.setMap(null);
    };
  }, [apiKey, places, scriptLocale]);

  const status: MapStatus = !apiKey ? "off" : state;
  return {
    container, status, positions, size,
    panTo: (id: string) => controls.current.panTo(id),
    zoomTo: (id: string) => controls.current.zoomTo(id),
    reset: () => controls.current.reset(),
  };
}
