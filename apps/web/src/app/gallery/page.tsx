import Link from "next/link";
import { CoastalShell } from "@/components/coastal-shell";
import { MediaCard, type PublicMedia } from "@/components/media-card";
import { SearchForm } from "@/components/search-form";
import { getViewer } from "@/lib/auth";
import { formatDate, listBeaches } from "@/lib/beaches";
import { isBeachId, parseCaptureDate } from "@/lib/media/rules";

type Props = { searchParams: Promise<{ beach?: string | string[]; date?: string | string[]; edit?: string }> };

export default async function GalleryPage({ searchParams }: Props) {
  const params = await searchParams;
  const { supabase, user } = await getViewer();
  const beaches = await listBeaches(supabase);
  const beach = isBeachId(params.beach) ? beaches.find((b) => b.id === params.beach) : undefined;
  const date = parseCaptureDate(params.date);
  const editing = params.edit === "1";
  const submitted = !editing && (params.beach !== undefined || params.date !== undefined);
  const selected = new URLSearchParams();
  if (beach) selected.set("beach", beach.id);
  if (date) selected.set("date", date);
  if (editing) selected.set("edit", "1");
  const resultUrl = selected.size ? `/gallery?${selected}` : "/gallery";

  if (!submitted || !beach || !date) {
    return (
      <CoastalShell active="gallery" guest={!user} returnTo={resultUrl}>
        <div className="coastal-heading">
          <h1>Find your footage</h1>
          <p>Choose where and when you surfed.</p>
        </div>
        <div className="coastal-columns">
          <div>
            {submitted ? (
              <p className="coastal-alert" role="alert">
                {!beach ? "Choose a beach from the list." : "Choose a valid date that is not in the future."}
              </p>
            ) : null}
            <SearchForm beaches={beaches} beach={beach?.id} date={typeof params.date === "string" ? params.date : undefined} />
          </div>
          <aside className="coastal-help">
            <h2>Published footage</h2>
            <p>Choose a beach and surf date to find published photos and clips. You can view them without signing in.</p>
          </aside>
        </div>
      </CoastalShell>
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
  const editUrl = `${resultUrl}&edit=1`;

  return (
    <CoastalShell active="gallery" guest={!user} returnTo={resultUrl}>
      <div className="coastal-heading">
        <h1>{!error && items.length === 0 ? "No footage yet" : "Your footage"}</h1>
        <p>Published photos and clips</p>
      </div>
      <div className="coastal-columns coastal-results">
        <div className="coastal-results-context">
          <dl className="coastal-summary">
            <div><dt>Beach</dt><dd>{beach.name}</dd></div>
            <div><dt>Date</dt><dd>{formatDate(date)}</dd></div>
          </dl>
          {items.length > 0 && !error ? (
            <Link className="coastal-button coastal-button-secondary" href={editUrl}>Change search</Link>
          ) : null}
        </div>
        <div className="coastal-results-list">
          {error ? (
            <>
              <p className="coastal-alert" role="alert">Could not load media right now. Try again.</p>
              <a className="coastal-button" href={resultUrl}>Try again</a>
              <Link className="coastal-button coastal-button-secondary" href={editUrl}>Change search</Link>
            </>
          ) : items.length === 0 ? (
            <>
              <section className="coastal-note coastal-empty">
                <h2>Nothing published for this beach and day yet.</h2>
                <p>Try another date or beach, or check again later.</p>
              </section>
              <Link className="coastal-button" href={editUrl}>Change search</Link>
              <Link className="coastal-button coastal-button-secondary" href="/gallery">Back to footage</Link>
            </>
          ) : (
            <>
              <p className="coastal-count">{items.length} {items.length === 1 ? "result" : "results"}</p>
              <ul className="coastal-gallery" aria-label="Published media">
                {items.map((item) => <MediaCard key={item.id} item={item} />)}
              </ul>
            </>
          )}
        </div>
      </div>
    </CoastalShell>
  );
}
