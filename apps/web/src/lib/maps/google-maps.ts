import type { Locale } from "@/lib/i18n/locale";

// The few parts of the Maps JavaScript API the surf map uses.
export type Position = { lat: number; lng: number };
export type Bounds = { north: number; south: number; east: number; west: number };
export type Padding = { top: number; right: number; bottom: number; left: number };

export type GoogleMapInstance = {
  fitBounds(bounds: Bounds, padding?: number | Padding): void;
  panTo(position: Position): void;
  setZoom(zoom: number): void;
  getZoom(): number | undefined;
};

export type MapProjection = {
  fromLatLngToContainerPixel(position: Position): { x: number; y: number } | null;
};

// google.maps.OverlayView: the page subclasses it to learn where a point is on screen.
export type OverlayViewInstance = {
  setMap(map: GoogleMapInstance | null): void;
  getProjection(): MapProjection | undefined | null;
};
export type OverlayViewConstructor = new () => OverlayViewInstance;

export type Libraries = {
  Map: new (element: HTMLElement, options: Record<string, unknown>) => GoogleMapInstance;
  OverlayView: OverlayViewConstructor;
};

declare global {
  interface Window {
    google?: { maps?: { importLibrary?: (name: string) => Promise<unknown> } };
    beachheroMapsReady?: () => void;
    gm_authFailure?: () => void;
  }
}

const LOAD_TIMEOUT = 10_000;
let script: Promise<void> | undefined;
let rejected = false;
const failures = new Set<() => void>();

function loadScript(apiKey: string, locale: Locale) {
  script ??= new Promise<void>((resolve, reject) => {
    const element = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      element.remove();
      // Allow a later visit to try again.
      script = undefined;
      reject(new Error("Google Maps could not load"));
    };
    const timer = setTimeout(fail, LOAD_TIMEOUT);
    window.beachheroMapsReady = () => {
      clearTimeout(timer);
      resolve();
    };
    // Google calls this when it refuses the key, sometimes after loading.
    window.gm_authFailure = () => {
      rejected = true;
      for (const report of failures) report();
    };
    element.async = true;
    element.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({
      key: apiKey, v: "weekly", loading: "async", callback: "beachheroMapsReady",
      language: locale === "es-CR" ? "es" : "en", region: "CR",
    })}`;
    element.addEventListener("error", fail);
    document.head.append(element);
  });
  return script;
}

export async function loadGoogleMaps(apiKey: string, locale: Locale, onRefused: () => void): Promise<Libraries> {
  failures.add(onRefused);
  if (rejected) onRefused();
  await loadScript(apiKey, locale);
  const load = window.google?.maps?.importLibrary;
  if (!load) throw new Error("Google Maps could not load");
  return (await load("maps")) as Libraries;
}
