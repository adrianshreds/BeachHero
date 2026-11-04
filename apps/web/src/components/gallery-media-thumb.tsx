"use client";

import { useState } from "react";

type GalleryMediaThumbProps = {
  src: string;
  alt: string;
  mediaType: "photo" | "video";
};

export function GalleryMediaThumb({
  src,
  alt,
  mediaType,
}: GalleryMediaThumbProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className="flex h-full w-full items-center justify-center bg-zinc-100 px-3 text-center text-xs font-medium text-zinc-500"
        role="img"
        aria-label={alt}
      >
        Image unavailable
      </div>
    );
  }

  if (mediaType === "video") {
    return (
      <video
        src={src}
        className="h-full w-full object-cover"
        muted
        playsInline
        preload="metadata"
        aria-label={alt}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    // Signed URL is short-lived; detail page remints on open.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      className="h-full w-full object-cover transition group-hover:opacity-95"
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
