/* eslint-disable @next/next/no-img-element -- media is served by our own authorized route, not next/image */
import { getTranslations } from "@/lib/i18n/server";
import Link from "next/link";

export type PublicMedia = {
  id: string;
  kind: "photo" | "clip";
  caption: string | null;
};

export async function MediaCard({ item, beach }: { item: PublicMedia; beach: string }) {
  const t = await getTranslations();
  const src = `/api/media/${item.id}`;
  const label = item.caption ?? (item.kind === "clip" ? t("surfClip") : t("surfPhoto"));
  return (
    <li className="coastal-card">
      <Link href={`/media/${item.id}`} aria-label={t(item.kind === "clip" ? "viewNamedClip" : "viewNamedPhoto", { label })}>
        <div className="coastal-thumb">
          <span className="coastal-media-kind" aria-hidden="true">{item.kind === "clip" ? t("clip") : t("photo")}</span>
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
