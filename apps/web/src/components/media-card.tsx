/* eslint-disable @next/next/no-img-element -- media is served by our own authorized route, not next/image */
import Link from "next/link";

export type PublicMedia = {
  id: string;
  kind: "photo" | "clip";
  caption: string | null;
};

export function MediaCard({ item, beach }: { item: PublicMedia; beach: string }) {
  const src = `/api/media/${item.id}`;
  const label = item.caption ?? (item.kind === "clip" ? "Surf clip" : "Surf photo");
  return (
    <li className="coastal-card">
      <Link href={`/media/${item.id}`} aria-label={`View footage: ${label} (${item.kind})`}>
        <div className="coastal-thumb">
          <span className="coastal-media-kind" aria-hidden="true">{item.kind === "clip" ? "Clip" : "Photo"}</span>
          {item.kind === "photo" ? (
            <img src={src} alt="" loading="lazy" />
          ) : (
            <video src={`${src}#t=0.1`} preload="metadata" muted playsInline aria-hidden="true" />
          )}
        </div>
        <div className="coastal-card-copy">
          <h2>{label}</h2>
          <p>{beach}</p>
        </div>
      </Link>
    </li>
  );
}
