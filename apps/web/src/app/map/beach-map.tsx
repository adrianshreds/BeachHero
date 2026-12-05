"use client";

import { useLocale, useTranslations } from "@/lib/i18n/client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { loadGoogleMaps, type MapMarker } from "./google-maps";
import styles from "./map.module.css";

export type MapPin = { id: string; name: string; position: { lat: number; lng: number } };

// Which side of its point each label takes, as Google's anchorLeft and
// anchorTop. At coast zoom the beaches sit close together (Dominical and Uvita
// are a few pixels apart on a phone), so labels fan out from their points.
type Side = "above" | "belowLeft" | "belowRight";
const ANCHORS: Record<Side, [string, string]> = {
  above: ["-50%", "-100%"], belowLeft: ["-100%", "0%"], belowRight: ["0%", "0%"],
};
const SIDES: Record<string, Side> = { pavones: "belowLeft", uvita: "belowRight", "santa-teresa": "belowLeft" };

function pinContent(name: string, selected: boolean, side: Side) {
  const element = document.createElement("div");
  element.className = styles.pin;
  element.dataset.side = side;
  element.dataset.selected = String(selected);
  element.textContent = name;
  return element;
}

// Google receives only the public beach coordinates and the area on screen.
// The visitor's own location is never given to the map.
export function BeachMap({ apiKey, pins, selected }: { apiKey: string | null; pins: MapPin[]; selected: string }) {
  const t = useTranslations();
  // The Maps script takes its language on its first load. The app's labels
  // may change later, without reconstructing the map or its markers.
  const [scriptLocale] = useState(useLocale());
  const router = useRouter();
  const container = useRef<HTMLDivElement>(null);
  const show = useRef<(id: string, pan: boolean) => void>(() => undefined);
  const latest = useRef(selected);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  // The map is created once. Selection changes only restyle and pan it.
  const places = JSON.stringify(pins);
  useEffect(() => {
    if (!apiKey) return;
    let cancelled = false;
    const created = new Map<string, MapMarker>();
    const list = JSON.parse(places) as MapPin[];
    loadGoogleMaps(apiKey, scriptLocale, () => setStatus("failed")).then(({ Map: GoogleMap, AdvancedMarkerElement }) => {
      if (cancelled || !container.current) return;
      const start = list.find((pin) => pin.id === latest.current) ?? list[0];
      const map = new GoogleMap(container.current, {
        center: start.position, zoom: 8, mapId: "DEMO_MAP_ID", streetViewControl: false, mapTypeControl: false,
      });
      const bounds = {
        north: Math.max(...list.map((pin) => pin.position.lat)), south: Math.min(...list.map((pin) => pin.position.lat)),
        east: Math.max(...list.map((pin) => pin.position.lng)), west: Math.min(...list.map((pin) => pin.position.lng)),
      };
      map.fitBounds(bounds, 48);
      for (const pin of list) {
        const isSelected = pin.id === latest.current;
        const side = SIDES[pin.id] ?? "above";
        const [anchorLeft, anchorTop] = ANCHORS[side];
        const marker = new AdvancedMarkerElement({
          map, position: pin.position, title: pin.name, gmpClickable: true, anchorLeft, anchorTop,
          content: pinContent(pin.name, isSelected, side), zIndex: isSelected ? 1 : 0,
        });
        marker.addEventListener("gmp-click", () => router.replace(`/map?beach=${pin.id}`, { scroll: false }));
        created.set(pin.id, marker);
      }
      show.current = (id, pan) => {
        for (const [pinId, marker] of created) {
          (marker.content as HTMLElement).dataset.selected = String(pinId === id);
          marker.zIndex = pinId === id ? 1 : 0;
        }
        const pin = list.find((candidate) => candidate.id === id);
        if (pan && pin) map.panTo(pin.position);
      };
      // The selection may have changed while the map was loading.
      show.current(latest.current, false);
      setStatus((current) => current === "failed" ? current : "ready");
    }).catch(() => {
      if (!cancelled) setStatus("failed");
    });
    return () => {
      cancelled = true;
      for (const marker of created.values()) marker.map = null;
      created.clear();
    };
  }, [apiKey, places, router, scriptLocale]);

  useEffect(() => {
    const changed = latest.current !== selected;
    latest.current = selected;
    show.current(selected, changed);
  }, [selected]);

  const unavailable = !apiKey || status === "failed";
  return (
    <div className={styles.mapArea}>
      {unavailable ? (
        <p className={`panel ${styles.mapNotice}`} role="status">
          {t("mapUnavailable")}
        </p>
      ) : (
        <>
          <div ref={container} className={styles.map} role="region" aria-label={t("mapRegion")} aria-busy={status === "loading"} />
          {status === "loading" ? <p className="muted" role="status">{t("mapLoading")}</p> : null}
        </>
      )}
    </div>
  );
}
