"use client";

import { useState } from "react";

type PublicMediaPreviewProps = {
  src: string;
  mediaType: "photo" | "video";
  description: string;
  thumbnail?: boolean;
};

/** Presentation only: src remains the existing access-checking media proxy. */
export function PublicMediaPreview({
  src,
  mediaType,
  description,
  thumbnail = false,
}: PublicMediaPreviewProps) {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const ready = () => setStatus((current) => current === "error" ? current : "ready");
  const failed = () => setStatus("error");
  const mediaClass = thumbnail
    ? "h-full w-full min-w-0 object-cover"
    : "mx-auto max-h-[70vh] w-full min-w-0 max-w-full object-contain";

  return (
    <div className={thumbnail ? "relative h-full w-full min-w-0" : "min-w-0 max-w-full"}>
      {status === "error" ? (
        <p role={thumbnail ? undefined : "status"} className="break-words p-4 text-center text-sm text-zinc-600">
          {thumbnail ? "Preview unavailable. Open to view details." : `This ${mediaType} could not be loaded. It may be unavailable or your connection may have been interrupted. Reload the page to try again, or return to the beach.`}
        </p>
      ) : mediaType === "video" ? (
        <video
          src={src}
          controls={!thumbnail}
          muted={thumbnail}
          playsInline
          preload="metadata"
          aria-label={description}
          aria-hidden={thumbnail || undefined}
          tabIndex={thumbnail ? -1 : undefined}
          className={`${mediaClass} bg-black`}
          onLoadedMetadata={ready}
          onError={failed}
          ref={(element) => {
            if (element?.error) failed();
            else if (element && element.readyState >= 1) ready();
          }}
        >
          Your browser does not support video playback.
        </video>
      ) : (
        // Local app proxy rechecks public access on every request.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={thumbnail ? "" : description}
          className={mediaClass}
          loading={thumbnail ? "lazy" : "eager"}
          onLoad={ready}
          onError={failed}
          ref={(element) => {
            // Cached images may finish before hydration attaches load/error handlers.
            if (element?.complete) {
              if (element.naturalWidth > 0) ready();
              else failed();
            }
          }}
        />
      )}
      {!thumbnail ? (
        <p role="status" className="break-words px-4 text-sm text-zinc-600">
          {status === "loading" ? mediaType === "video" ? "Loading video information…" : "Loading photo…" : ""}
        </p>
      ) : null}
    </div>
  );
}
