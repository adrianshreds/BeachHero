/* eslint-disable @next/next/no-img-element -- bytes come from our authorized media route */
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
  const item = await highlight(supabase, beachId);
  return (
    <section className={`panel ${styles.highlight}`} aria-labelledby="highlight-heading">
      <h3 id="highlight-heading">Most shakas · Last 12 hours</h3>
      {item === "error" ? (
        <>
          <p className="error" role="alert">Could not load the shaka highlight.</p>
          <a href={`/map?beach=${beachId}`}>Try again</a>
        </>
      ) : item === null ? (
        <p>No shakas here in the last 12 hours.</p>
      ) : (
        <Link href={`/media/${item.id}`} className={styles.highlightLink}>
          <span className={styles.thumb}>
            {item.kind === "photo"
              ? <img src={`/api/media/${item.id}?preview=card`} alt="" />
              : <span className={styles.clipTile}><span aria-hidden="true">▶</span> Clip</span>}
          </span>
          <span>
            <strong>{item.caption ?? (item.kind === "clip" ? "Surf clip" : "Surf photo")}</strong>
            <span>{item.shakas} {item.shakas === 1 ? "shaka" : "shakas"} · View {item.kind}</span>
          </span>
        </Link>
      )}
    </section>
  );
}
