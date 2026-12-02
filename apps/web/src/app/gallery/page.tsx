import Link from "next/link";
import { MediaCard, type PublicMedia } from "@/components/media-card";
import { SearchForm } from "@/components/search-form";
import { formatDate, listBeaches } from "@/lib/beaches";
import { isBeachId, parseCaptureDate } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

type Props = { searchParams: Promise<{ beach?: string; date?: string }> };

export default async function GalleryPage({ searchParams }: Props) {
  const params = await searchParams;
  const supabase = await createClient();
  const beaches = await listBeaches(supabase);
  const beach = isBeachId(params.beach) ? beaches.find((b) => b.id === params.beach) : undefined;
  const date = parseCaptureDate(params.date);

  if (!beach || !date) {
    return (
      <>
        <h1>Find media</h1>
        <p className="error" role="alert">
          {!beach ? "Choose a beach from the list." : "Choose a valid date that is not in the future."}
        </p>
        <SearchForm beaches={beaches} beach={beach?.id} date={params.date} />
      </>
    );
  }

  const { data, error } = await supabase
    .from("media")
    .select("id, kind, caption")
    .eq("status", "published")
    .is("deleting_at", null)
    .eq("beach_id", beach.id)
    .eq("captured_on", date)
    .order("published_at", { ascending: false })
    .limit(200);

  const items = (data ?? []) as PublicMedia[];

  return (
    <>
      <h1>
        {beach.name}, {formatDate(date)}
      </h1>
      <SearchForm beaches={beaches} beach={beach.id} date={date} />
      {error ? (
        <p className="error" role="alert">
          Could not load media right now. Try again.
        </p>
      ) : items.length === 0 ? (
        <p className="muted">
          Nothing published for this beach and day yet. Try another day, or <Link href="/">go back</Link>.
        </p>
      ) : (
        <>
          <p className="muted">
            {items.length} {items.length === 1 ? "item" : "items"}
          </p>
          <ul className="grid" aria-label="Published media">
            {items.map((item) => (
              <MediaCard key={item.id} item={item} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}
