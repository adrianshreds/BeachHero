import Link from "next/link";
import { PublicMediaPreview } from "@/components/public-media-preview";
import { StatePanel } from "@/components/state-panel";
import type { PublicGalleryItem } from "@/lib/media/gallery";
import { isValidCaptureLocalDate } from "@/lib/media/capture-date";
import { PUBLIC_GALLERY_MAX_PAGE, publicGalleryHref, publicMediaNavigation } from "@/lib/media/public-navigation";

type PublicGalleryProps = {
  beachName: string;
  beachSlug: string;
  /** Selected public capture-date filter; omitted for the legacy beach-wide gallery. */
  captureLocalDate?: string;
  /** 1-based gallery page carried into viewer links; defaults to 1. */
  page?: number;
  hasNextPage?: boolean;
  result:
    | { ok: true; items: PublicGalleryItem[] }
    | { ok: false; items: []; message: string };
};

function formatCaptureDate(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export function PublicGallery({
  beachName,
  beachSlug,
  captureLocalDate,
  page = 1,
  hasNextPage = false,
  result,
}: PublicGalleryProps) {
  const selectedDate = isValidCaptureLocalDate(captureLocalDate) ? captureLocalDate : undefined;
  const beachPath = `/beaches/${encodeURIComponent(beachSlug)}`;
  const recoveryActionClassName =
    "inline-flex min-h-11 items-center justify-center border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900";

  return (
    <section aria-labelledby="gallery-heading" className="min-w-0 space-y-4 break-words">
      <div>
        <h2
          id="gallery-heading"
          className="text-xl font-semibold tracking-tight text-zinc-900"
        >
          Public gallery
        </h2>
        <p className="mt-1 text-sm text-zinc-500">
          Published photos and videos for {beachName}.
        </p>
      </div>

      {!result.ok ? (
        <StatePanel
          variant="error"
          title="Gallery unavailable"
          description={result.message}
          action={
            // Native GET intentionally reloads results, including the current URL.
            <form action={beachPath} method="get">
              {selectedDate ? (
                <input type="hidden" name="captureDate" value={selectedDate} />
              ) : null}
              {page > 1 ? <input type="hidden" name="page" value={page} /> : null}
              <button type="submit" className={recoveryActionClassName}>
                Try again
              </button>
            </form>
          }
        />
      ) : result.items.length === 0 && page > 1 ? (
        <StatePanel
          variant="empty"
          title="No more public media"
          description={`This page of ${beachName} results is empty. Go back to the first page.`}
          action={
            <Link href={publicGalleryHref(beachSlug, selectedDate, 1)} className={recoveryActionClassName}>
              First page
            </Link>
          }
        />
      ) : result.items.length === 0 ? (
        <StatePanel
          variant="empty"
          title={selectedDate ? "No public media for this date" : "No public media yet"}
          description={selectedDate
            ? `No published photos or videos for ${beachName} on ${selectedDate}. Browse all dates for this beach.`
            : `No photos or videos have been published for ${beachName} yet. Explore another beach.`}
          action={
            <Link
              href={selectedDate ? beachPath : "/beaches"}
              className={recoveryActionClassName}
            >
              {selectedDate ? "Show all dates" : "Browse other beaches"}
            </Link>
          }
        />
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {result.items.map((item, index, items) => (
            <li key={item.id} className="min-w-0">
              <Link
                href={publicMediaNavigation(beachSlug, item.id, captureLocalDate, page).detailHref}
                // The gallery position keeps each link name unique when beach,
                // credit and date match (HERO-79). Visible UI is unchanged.
                aria-label={`View ${item.mediaType} at ${beachName} by ${item.photographerDisplayName} on ${formatCaptureDate(item.captureLocalDate)} (${index + 1} of ${items.length})`}
                className="group block min-w-0 overflow-hidden border border-zinc-200 bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
              >
                <div className="relative aspect-square">
                  <PublicMediaPreview
                    key={`${item.id}:${item.mediaType}:${item.publicUrl}`}
                    src={item.publicUrl}
                    mediaType={item.mediaType}
                    description={`${item.mediaType === "video" ? "Video" : "Photo"} at ${beachName} by ${item.photographerDisplayName}`}
                    thumbnail
                  />
                  {item.mediaType === "video" ? (
                    <span className="absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-white">
                      Video
                    </span>
                  ) : null}
                </div>
                <div className="space-y-0.5 bg-white px-2.5 py-2">
                  <p className="truncate text-xs font-medium text-zinc-900">
                    {item.photographerDisplayName}
                  </p>
                  <p className="text-[11px] text-zinc-500">
                    {formatCaptureDate(item.captureLocalDate)}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {result.ok && result.items.length > 0 && (page > 1 || hasNextPage) ? (
        <nav aria-label="Public gallery pages" className="flex flex-wrap items-center gap-3">
          {page > 1 ? (
            <Link href={publicGalleryHref(beachSlug, selectedDate, page - 1)} rel="prev" className={recoveryActionClassName}>
              Previous page
            </Link>
          ) : null}
          <span className="text-sm text-zinc-600" aria-current="page">Page {page}</span>
          {hasNextPage && page < PUBLIC_GALLERY_MAX_PAGE ? (
            <Link href={publicGalleryHref(beachSlug, selectedDate, page + 1)} rel="next" className={recoveryActionClassName}>
              Next page
            </Link>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}
