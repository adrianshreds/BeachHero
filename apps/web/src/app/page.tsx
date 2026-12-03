/* eslint-disable @next/next/no-img-element -- local icons are exact Figma exports */
import Link from "next/link";
import { CoastalShell } from "@/components/coastal-shell";
import { getViewer } from "@/lib/auth";
import { formatDate, listBeaches } from "@/lib/beaches";

export default async function Home() {
  const { supabase, user } = await getViewer();
  const { data: recent } = await supabase
    .from("media")
    .select("beach_id, captured_on")
    .eq("status", "published")
    .is("deleting_at", null)
    .order("published_at", { ascending: false })
    .limit(100);

  const seen = new Set<string>();
  const days: { beach_id: string; captured_on: string }[] = [];
  for (const row of recent ?? []) {
    const key = `${row.beach_id}|${row.captured_on}`;
    if (seen.has(key)) continue;
    seen.add(key);
    days.push(row);
    if (days.length >= 8) break;
  }
  const beachName = new Map((days.length ? await listBeaches(supabase) : []).map((b) => [b.id, b.name]));

  return (
    <CoastalShell active="home" guest={!user}>
      <div className="coastal-heading">
        <h1>Your surf</h1>
        <p>Find photos and clips from the day you surfed.</p>
      </div>
      <div className="coastal-columns">
        <section className="coastal-home-card" aria-labelledby="find-heading">
          <div className="coastal-icon-tile"><img src="/coastal/camera.svg" alt="" /></div>
          <h2 id="find-heading">Find your footage</h2>
          <p>Search by beach and date to see what photographers have published.</p>
          <Link className="coastal-button" href="/gallery">Find footage</Link>
        </section>
        <div className="coastal-side-stack">
          <section className="coastal-note" aria-labelledby="public-gallery-heading">
            <h2 id="public-gallery-heading"><img src="/coastal/shield.svg" alt="" /> No account needed</h2>
            <p>Browse published photos and clips without signing in.</p>
          </section>
          {days.length > 0 ? (
            <section className="coastal-recent" aria-labelledby="recent-heading">
              <h2 id="recent-heading">Recently published</h2>
              <ul>
                {days.map((d) => (
                  <li key={`${d.beach_id}|${d.captured_on}`}>
                    <Link href={`/gallery?beach=${encodeURIComponent(d.beach_id)}&date=${d.captured_on}`}>
                      {beachName.get(d.beach_id) ?? d.beach_id}, {formatDate(d.captured_on)}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </CoastalShell>
  );
}
