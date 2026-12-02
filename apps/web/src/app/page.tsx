import Link from "next/link";
import { SearchForm } from "@/components/search-form";
import { formatDate, listBeaches } from "@/lib/beaches";
import { createClient } from "@/lib/supabase/server";

export default async function Home() {
  const supabase = await createClient();
  const beaches = await listBeaches(supabase);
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
  const beachName = new Map(beaches.map((b) => [b.id, b.name]));

  return (
    <>
      <h1>Find your surf photos and clips</h1>
      <p className="muted">Pick the beach and the day you surfed. No account needed to look.</p>
      <SearchForm beaches={beaches} />
      {days.length > 0 ? (
        <section aria-labelledby="recent-heading">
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
    </>
  );
}
