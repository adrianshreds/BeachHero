"use client";

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { placePins, type PinPlacement } from "@/lib/maps/place-pins";
import type { Point } from "@/lib/maps/use-surf-map";
import styles from "./surf-map.module.css";

export type { PinPlacement } from "@/lib/maps/place-pins";

type FrameProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  container: React.RefObject<HTMLDivElement | null>;
  loading: boolean;
  label: string;
  children?: ReactNode;
};

// The map canvas with a layer of beach buttons on top. Only the buttons take pointer
// events, so dragging anywhere else moves the map.
export function SurfMapFrame({ container, loading, label, className, children, ...rest }: FrameProps) {
  return (
    <div {...rest} className={`${styles.frame} ${className ?? ""}`} role="region" aria-label={label} aria-busy={loading}>
      <div ref={container} className={styles.canvas} />
      <div className={styles.pins}>{children}</div>
    </div>
  );
}

// Places one beach button and its dot. Nothing is drawn until the map reports the point.
export function PinSlot({ point, placement, selected, children }: {
  point: Point | undefined; placement: PinPlacement | undefined; selected: boolean; children: ReactNode;
}) {
  if (!point || !placement) return null;
  const { side, dy } = placement;
  return (
    <div className={styles.slot} data-side={side} data-active={selected} data-shift={dy < 0 ? "up" : dy > 0 ? "down" : undefined}
      style={{ left: point.x, top: point.y, "--shift": `${dy}px`, "--length": `${Math.abs(dy)}px` } as CSSProperties}>
      <span className={styles.dot} aria-hidden="true" />
      {children}
    </div>
  );
}

export const pinClass = styles.pin;

// Where each beach label goes, from the points the map reports. Nothing is placed until the map
// has reported a size and every point.
export function layoutPins(pins: { id: string; name: string }[], positions: Record<string, Point>, size: { w: number; h: number }) {
  const known = pins.flatMap((pin) => positions[pin.id] ? [{ ...pin, ...positions[pin.id] }] : []);
  return size.w > 0 && known.length > 0 ? placePins(known, size) : {};
}
