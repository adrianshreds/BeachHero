/* eslint-disable @next/next/no-img-element -- bytes come from our authorized media route */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Shows a small authorized rendition in a fixed-ratio frame. Only the lead is requested
 * with the page; the others wait until they are on screen.
 */
export function LandingPhoto({ src, lead }: { src: string; lead: boolean }) {
  const frame = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(lead);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    if (visible || !frame.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [visible]);

  // The server-rendered lead can finish or fail before React attaches its handlers.
  const settled = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete) setState(image.naturalWidth > 0 ? "ready" : "failed");
  }, []);

  return (
    <span className="coastal-capture-media" data-state={state} ref={frame}>
      {state !== "ready" ? (
        <span className="coastal-capture-status">
          {state === "failed" ? "Photo preview unavailable. Open details." : "Photo preview loading"}
        </span>
      ) : null}
      {visible && state !== "failed" ? (
        <img
          ref={settled}
          src={src}
          alt=""
          decoding="async"
          fetchPriority={lead ? "high" : "auto"}
          onLoad={() => setState("ready")}
          onError={() => setState("failed")}
        />
      ) : null}
    </span>
  );
}
