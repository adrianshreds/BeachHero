import { pageTitle } from "@/lib/i18n/page-title";
import { getLocale } from "@/lib/i18n/server";
import { plural, translations } from "@/lib/i18n/messages";
import Link from "next/link";
import { CoastalShell } from "@/components/coastal-shell";
import { MediaCard, type PublicMedia } from "@/components/media-card";
import { SearchForm } from "@/components/search-form";
import { getViewer } from "@/lib/auth";
import { formatDate, listBeaches } from "@/lib/beaches";
import { isBeachId, parseCaptureDate } from "@/lib/media/rules";

type Props = { searchParams: Promise<{ beach?: string | string[]; date?: string | string[]; edit?: string }> };

export default async function GalleryPage({ searchParams }: Props) {
  const locale = await getLocale();
  const t = translations(locale);
  const params = await searchParams;
  const { db, user } = await getViewer();
  const beaches = await listBeaches(db);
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
          <h1>{t("galleryTitle")}</h1>
          <p>{t("galleryHelp")}</p>
        </div>
        <div className="coastal-columns">
          <div>
            {submitted ? (
              <p className="error" role="alert">
                {!beach ? t("beachFromList") : t("galleryInvalidDate")}
              </p>
            ) : null}
            <SearchForm beaches={beaches} beach={beach?.id} date={typeof params.date === "string" ? params.date : undefined} />
          </div>
          <aside className="panel coastal-help">
            <h2>{t("publishedFootage")}</h2>
            <p>{t("guestGalleryHelp")}</p>
          </aside>
        </div>
      </CoastalShell>
    );
  }

  // Only captures with a validated public rendition are listed, before the limit applies.
  const { data, error } = await db.rpc("public_gallery", { p_beach_id: beach.id, p_date: date, p_limit: 200 });
  const items = (data ?? []) as PublicMedia[];
  const editUrl = `${resultUrl}&edit=1`;

  return (
    <CoastalShell active="gallery" guest={!user} returnTo={resultUrl}>
      <div className="coastal-heading">
        <h1>{!error && items.length === 0 ? t("galleryNoFootage") : t("galleryYourFootage")}</h1>
        <p>{t("galleryPublished")}</p>
      </div>
      <div className="coastal-columns coastal-results">
        <div className="coastal-results-context">
          <dl className="coastal-summary">
            <div><dt>{t("beach")}</dt><dd>{beach.name}</dd></div>
            <div><dt>{t("date")}</dt><dd>{formatDate(date, locale)}</dd></div>
          </dl>
          {items.length > 0 && !error ? (
            <Link className="button secondary coastal-button" href={editUrl}>{t("changeSearch")}</Link>
          ) : null}
        </div>
        <div className="coastal-results-list">
          {error ? (
            <>
              <p className="error" role="alert">{t("galleryFailed")}</p>
              <a className="button coastal-button" href={resultUrl}>{t("tryAgain")}</a>
              <Link className="button secondary coastal-button" href={editUrl}>{t("changeSearch")}</Link>
            </>
          ) : items.length === 0 ? (
            <>
              <section className="panel coastal-note coastal-empty">
                <h2>{t("galleryEmpty")}</h2>
                <p>{t("tryDifferentBeachDate")}</p>
              </section>
              <Link className="button coastal-button" href={editUrl}>{t("changeSearch")}</Link>
              <Link className="button secondary coastal-button" href="/gallery">{t("backToFootage")}</Link>
            </>
          ) : (
            <>
              <p className="coastal-count">{plural(locale, items.length, "resultOne", "resultOther")}</p>
              <ul className="coastal-gallery" aria-label={t("publishedMedia")}>
                {items.map((item) => <MediaCard key={item.id} item={item} beach={beach.name} />)}
              </ul>
            </>
          )}
        </div>
      </div>
    </CoastalShell>
  );
}

export const generateMetadata = () => pageTitle("titleGallery");
