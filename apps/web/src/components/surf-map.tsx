"use client";

import { useEffect, useRef, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { isUsable, placePins, type PinArea, type PinPlacement } from "@/lib/maps/place-pins";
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
    <div {...rest} className={`${styles.frame} ${className ?? ""}`} role="region" aria-label={label} aria-busy={loading} data-surf-map="">
      <div ref={container} className={styles.canvas} />
      <div className={styles.pins}>{children}</div>
    </div>
  );
}

// Places one beach button and its dot. Nothing is drawn until the map reports the point, and a beach
// panned or zoomed out of sight (or under the preview) gets no placement, so it has no button to focus
// or click: focus never lands on something the visitor cannot see. The beach list reaches every beach.
export function PinSlot({ point, placement, selected, children, ...rest }: {
  point: Point | undefined; placement: PinPlacement | undefined; selected: boolean; children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "children" | "style">) {
  if (!point || !placement) return null;
  const { side, dy } = placement;
  return (
    <div {...rest} className={styles.slot} data-side={side} data-active={selected} data-shift={dy < 0 ? "up" : dy > 0 ? "down" : undefined}
      style={{ left: point.x, top: point.y, "--shift": `${dy}px`, "--length": `${Math.abs(dy)}px` } as CSSProperties}>
      <span className={styles.dot} aria-hidden="true" />
      {children}
    </div>
  );
}

export const pinClass = styles.pin;

// Where each beach label goes, from the points the map reports. Nothing is placed until the map
// has reported a size and every point.
export function layoutPins(pins: { id: string; name: string }[], positions: Record<string, Point>, size: PinArea, prefer?: "left") {
  // Beaches out of sight get no label and take no room from the ones in view.
  const known = pins.flatMap((pin) => positions[pin.id] && isUsable(positions[pin.id], size) ? [{ ...pin, ...positions[pin.id] }] : []);
  return size.w > 0 && known.length > 0 ? placePins(known, size, prefer) : {};
}

// When the map stops working (Google refuses the key, or never answers) while a beach button on it
// has focus, the buttons go away and focus would fall to the top of the page. Move it to `target`
// (the heading above the list, or the message) instead. Someone not using the map is left alone.
export function useRescueFocus(failed: boolean, target: RefObject<HTMLElement | null>, preventScroll = true) {
  const onMap = useRef(false);
  useEffect(() => {
    const entered = (event: FocusEvent) => { onMap.current = event.target instanceof Element && event.target.closest("[data-surf-map]") !== null; };
    document.addEventListener("focusin", entered);
    return () => document.removeEventListener("focusin", entered);
  }, []);
  useEffect(() => {
    // The last thing focused was on the map and nothing else has focus now: the focused button was removed.
    if (!failed || !onMap.current || (document.activeElement && document.activeElement !== document.body)) return;
    onMap.current = false;
    target.current?.focus({ preventScroll });
  }, [failed, target, preventScroll]);
}
