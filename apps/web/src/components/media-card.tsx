/* eslint-disable @next/next/no-img-element -- media is served by our own authorized route, not next/image */
import Link from "next/link";

export type PublicMedia = {
  id: string;
  kind: "photo" | "clip";
  caption: string | null;
};

export function MediaCard({ item }: { item: PublicMedia }) {
  const src = `/api/media/${item.id}`;
  const label = item.caption ?? (item.kind === "clip" ? "Surf clip" : "Surf photo");
  return (
    <li className="card">
      <Link href={`/media/${item.id}`} className="thumb" aria-label={`Open ${item.kind}: ${label}`}>
        {item.kind === "photo" ? (
          <img src={src} alt={label} loading="lazy" />
        ) : (
          <>
            <video src={`${src}#t=0.1`} preload="metadata" muted playsInline aria-hidden="true" />
            <span className="badge clip">Clip</span>
          </>
        )}
      </Link>
      <div className="meta">{label}</div>
    </li>
  );
}
