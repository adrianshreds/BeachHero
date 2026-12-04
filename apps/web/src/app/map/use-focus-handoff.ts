"use client";

import { useCallback, useEffect, useRef } from "react";

type Watch = { origin: Element; moved: boolean; stop: () => void };

// For an action that may remove the control that started it. arm() when the
// action starts, settle() once the control may be gone. Focus is moved only if
// it was on that control, the control disappeared and the person did not go
// somewhere else in the meantime.
export function useFocusHandoff() {
  const watch = useRef<Watch | null>(null);

  const arm = useCallback((origin: Element | null) => {
    watch.current?.stop();
    watch.current = null;
    if (!origin || document.activeElement !== origin) return;
    const next: Watch = { origin, moved: false, stop: () => undefined };
    const note = (event: Event) => {
      if (!(event.target instanceof Node) || !origin.contains(event.target)) next.moved = true;
    };
    document.addEventListener("focusin", note, true);
    document.addEventListener("pointerdown", note, true);
    next.stop = () => {
      document.removeEventListener("focusin", note, true);
      document.removeEventListener("pointerdown", note, true);
    };
    watch.current = next;
  }, []);

  const settle = useCallback((target: HTMLElement | null) => {
    const current = watch.current;
    if (!current || current.origin.isConnected) return;
    current.stop();
    watch.current = null;
    const active = document.activeElement;
    if (!current.moved && (!active || active === document.body)) target?.focus();
  }, []);

  useEffect(() => () => watch.current?.stop(), []);
  return { arm, settle };
}
