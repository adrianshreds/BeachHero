import type { Locale } from "@/lib/i18n/locale";

// The few parts of the Maps JavaScript API this page uses.
export type MapMarker = {
  map: unknown;
  content: Node | null | undefined;
  zIndex: number | null | undefined;
  addEventListener(type: "gmp-click", listener: () => void): void;
};

type Position = { lat: number; lng: number };

type Libraries = {
  Map: new (element: HTMLElement, options: Record<string, unknown>) => {
    fitBounds(bounds: { north: number; south: number; east: number; west: number }, padding: number): void;
    panTo(position: Position): void;
  };
  AdvancedMarkerElement: new (options: Record<string, unknown>) => MapMarker;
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
  const [maps, marker] = await Promise.all([load("maps"), load("marker")]);
  return { ...(maps as Pick<Libraries, "Map">), ...(marker as Pick<Libraries, "AdvancedMarkerElement">) };
}
