/* eslint-disable @next/next/no-img-element -- use an authorized rendition or a local responsive image */
"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useCallback, useState } from "react";

type HeroCapture = { src: string; beach: string; date: string; capturedOn: string; caption: string | null };

export function LandingHeroPhoto({ capture }: { capture?: HeroCapture }) {
  const t = useTranslations();
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const settled = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete) setState(image.naturalWidth > 0 ? "ready" : "failed");
  }, []);
  const showCapture = capture && state !== "failed";

  return (
    <figure className="landing-hero-photo">
      {showCapture ? (
        <img
          ref={settled}
          src={capture.src}
          alt=""
          fetchPriority="high"
          onLoad={() => setState("ready")}
          onError={() => setState("failed")}
        />
      ) : (
        <img
          src="/coastal/editorial-surf-1280.webp"
          srcSet="/coastal/editorial-surf-640.webp 640w, /coastal/editorial-surf-1280.webp 1280w"
          sizes="(min-width: 760px) 72vw, 100vw"
          width="1280"
          height="853"
          alt={t("heroEditorialAlt")}
          fetchPriority="high"
        />
      )}
      {showCapture ? (
        state === "ready" && (
          <figcaption>
            <span>{capture.beach}</span>
            <time dateTime={capture.capturedOn}>{capture.date}</time>
            {capture.caption ? <span className="landing-hero-caption">{capture.caption}</span> : null}
          </figcaption>
        )
      ) : (
        <figcaption>{t("heroEditorialCredit")}</figcaption>
      )}
    </figure>
  );
}
