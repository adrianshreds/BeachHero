import Link from "next/link";
import { PublicMediaPreview } from "@/components/public-media-preview";
import { EmptyState } from "@/components/empty-state";
import { StatePanel } from "@/components/state-panel";
import type { PublicGalleryItem } from "@/lib/media/gallery";
import { publicMediaNavigation } from "@/lib/media/public-navigation";

type PublicGalleryProps = {
  beachName: string;
  beachSlug: string;
  /** Selected public capture-date filter; omitted for the legacy beach-wide gallery. */
  captureLocalDate?: string;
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
  result,
}: PublicGalleryProps) {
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
          Published public photos and videos for {beachName}.
          Private match candidates and unpublished uploads never appear here.
        </p>
      </div>

      {!result.ok ? (
        <StatePanel
          variant="error"
          title="Gallery unavailable"
          description={result.message}
        />
      ) : result.items.length === 0 ? (
        <EmptyState
          title={captureLocalDate ? "No public media for this date" : "No public media yet"}
          description={captureLocalDate
            ? `No public media published for ${beachName} on ${captureLocalDate}. Try another date or clear the date filter.`
            : `No public media has been published for ${beachName} yet. Check back after photographers publish footage.`}
        />
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {result.items.map((item) => (
            <li key={item.id} className="min-w-0">
              <Link
                href={publicMediaNavigation(beachSlug, item.id, captureLocalDate).detailHref}
                aria-label={`View ${item.mediaType} at ${beachName} by ${item.photographerDisplayName} on ${formatCaptureDate(item.captureLocalDate)}`}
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
    </section>
  );
}
