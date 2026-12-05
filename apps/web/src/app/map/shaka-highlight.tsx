/* eslint-disable @next/next/no-img-element -- bytes come from our authorized media route */
import { plural, translations } from "@/lib/i18n/messages";
import { getLocale } from "@/lib/i18n/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import styles from "./map.module.css";

type Highlight = { id: string; kind: "photo" | "clip"; caption: string | null; shakas: number };

// The ranking is HERO-6's. The capture is then read under the viewer's normal
// visibility rules. An error is never presented as "no shakas".
async function highlight(supabase: SupabaseClient, beachId: string): Promise<Highlight | null | "error"> {
  const ranked = await supabase.rpc("beach_shaka_highlight", { p_beach_id: beachId });
  if (ranked.error) return "error";
  const top = (ranked.data as { media_id: string; shaka_count: number }[] | null)?.[0];
  if (!top) return null;
  const media = await supabase.from("media").select("id, kind, caption")
    .eq("id", top.media_id).eq("beach_id", beachId).eq("status", "published").is("deleting_at", null).maybeSingle();
  // The capture was ranked but cannot be shown now, so the truth is unknown.
  if (media.error || !media.data) return "error";
  return { ...(media.data as Omit<Highlight, "shakas">), shakas: Number(top.shaka_count) };
}

// A photo shows its small rendition. Clips have none, so they get a labelled
// tile: the original is fetched only on the capture's own page.
export async function ShakaHighlight({ supabase, beachId }: { supabase: SupabaseClient; beachId: string }) {
  const locale = await getLocale();
  const t = translations(locale);
  const item = await highlight(supabase, beachId);
  return (
    <section className={`panel ${styles.highlight}`} aria-labelledby="highlight-heading">
      <h3 id="highlight-heading">{t("mostShakas")}</h3>
      {item === "error" ? (
        <>
          <p className="error" role="alert">{t("highlightFailed")}</p>
          <a href={`/map?beach=${beachId}`}>{t("tryAgain")}</a>
        </>
      ) : item === null ? (
        <p>{t("highlightEmpty")}</p>
      ) : (
        <Link href={`/media/${item.id}`} className={styles.highlightLink}>
          <span className={styles.thumb}>
            {item.kind === "photo"
              ? <img src={`/api/media/${item.id}?preview=card`} alt="" />
              : <span className={styles.clipTile}><span aria-hidden="true">▶</span> {t("clip")}</span>}
          </span>
          <span>
            <strong>{item.caption ?? (item.kind === "clip" ? t("surfClip") : t("surfPhoto"))}</strong>
            <span>{item.kind === "photo"
              ? plural(locale, item.shakas, "highlightPhotoOne", "highlightPhotoOther")
              : plural(locale, item.shakas, "highlightClipOne", "highlightClipOther")}</span>
          </span>
        </Link>
      )}
    </section>
  );
}
