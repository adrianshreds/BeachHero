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
    <li className="coastal-card">
      <Link href={`/media/${item.id}`} aria-label={`View footage: ${label} (${item.kind})`}>
        <div className="coastal-thumb">
          {item.kind === "photo" ? (
            <img src={src} alt="" loading="lazy" />
          ) : (
            <video src={`${src}#t=0.1`} preload="metadata" muted playsInline aria-hidden="true" />
          )}
        </div>
        <h2>{label}</h2>
        <p>{item.kind === "clip" ? "Surf clip" : "Surf photo"}</p>
        <span className="coastal-button">View footage</span>
      </Link>
    </li>
  );
}
