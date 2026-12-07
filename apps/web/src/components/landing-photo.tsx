/* eslint-disable @next/next/no-img-element -- bytes come from our authorized media route */
"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The authorized card rendition is requested when its fixed-ratio frame enters view.
 */
export function LandingPhoto({ src }: { src: string }) {
  const t = useTranslations();
  const frame = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    if (visible || !frame.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [visible]);

  const settled = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete) setState(image.naturalWidth > 0 ? "ready" : "failed");
  }, []);

  return (
    <span className="coastal-capture-media" data-state={state} ref={frame}>
      {state !== "ready" ? (
        <span className="coastal-capture-status" aria-hidden={state === "loading" || undefined}>
          {state === "failed" ? t("previewUnavailable") : t("previewLoading")}
        </span>
      ) : null}
      {visible && state !== "failed" ? (
        <img
          ref={settled}
          src={src}
          alt=""
          decoding="async"
          onLoad={() => setState("ready")}
          onError={() => setState("failed")}
        />
      ) : null}
    </span>
  );
}
