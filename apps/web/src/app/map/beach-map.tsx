"use client";

import { useTranslations } from "@/lib/i18n/client";
import { pinLabel } from "@/lib/maps/place-pins";
import { useSurfMap } from "@/lib/maps/use-surf-map";
import { PinSlot, layoutPins, SurfMapFrame, pinClass, useRescueFocus } from "@/components/surf-map";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import styles from "./map.module.css";

// `label`: the shorter text the pin shows instead of the full name (BEACH_PLACES mapLabel).
export type MapPin = { id: string; name: string; label?: string; position: { lat: number; lng: number } };

const shownName = (pin: MapPin) => pin.label ?? pinLabel(pin.name);

// Only the surf beaches are on the map. Selecting one (here or in the list) moves
// the map to it and shows its quick view.
export function BeachMap({ apiKey, pins, selected }: { apiKey: string | null; pins: MapPin[]; selected: string }) {
  const t = useTranslations();
  const router = useRouter();
  const map = useSurfMap({ apiKey, pins });
  const shown = useRef(selected);
  const { status, panTo } = map;
  // Laid out by the text each pin shows, so a short label is placed at its own width.
  const placements = layoutPins(pins.map((pin) => ({ id: pin.id, name: shownName(pin) })), map.positions, map.size);

  // The map is created once. A later selection only moves it.
  useEffect(() => {
    if (status !== "ready" || shown.current === selected) return;
    shown.current = selected;
    panTo(selected);
  }, [selected, status, panTo]);

  const notice = useRef<HTMLParagraphElement>(null);
  const unavailable = status === "off" || status === "failed";
  useRescueFocus(status === "failed", notice);

  if (unavailable) {
    return (
      <div className={styles.mapArea}>
        <p ref={notice} tabIndex={-1} className={`panel ${styles.mapNotice}`} role="status">{t("mapUnavailable")}</p>
      </div>
    );
  }
  return (
    <div className={styles.mapArea}>
      <SurfMapFrame container={map.container} loading={status === "loading"} label={t("mapRegion")} className={styles.map}>
        {pins.map((pin) => (
          <PinSlot key={pin.id} point={map.positions[pin.id]} placement={placements[pin.id]} selected={pin.id === selected}>
            <button type="button" className={pinClass} data-selected={String(pin.id === selected)}
              aria-label={shownName(pin) === pin.name ? undefined : pin.name}
              aria-pressed={pin.id === selected} onClick={() => router.replace(`/map?beach=${pin.id}`, { scroll: false })}>{shownName(pin)}</button>
          </PinSlot>
        ))}
      </SurfMapFrame>
      {status === "loading" ? <p className="muted" role="status">{t("mapLoading")}</p> : null}
    </div>
  );
}
