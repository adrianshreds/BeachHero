import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { StatePanel } from "@/components/state-panel";
import type { PublicGalleryItem } from "@/lib/media/gallery";

type PublicGalleryProps = {
  beachName: string;
  beachSlug: string;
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
  result,
}: PublicGalleryProps) {
  return (
    <section aria-labelledby="gallery-heading" className="space-y-4">
      <div>
        <h2
          id="gallery-heading"
          className="text-xl font-semibold tracking-tight text-zinc-900"
        >
          Public gallery
        </h2>
        <p className="mt-1 text-sm text-zinc-500">
          Moderated, photographer-approved photos and videos for {beachName}.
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
          title="No public media yet"
          description={`Nothing approved for ${beachName} has been published. Check back after photographers publish Surf Drops and moderators approve them.`}
        />
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {result.items.map((item) => (
            <li key={item.id}>
              <Link
                href={`/beaches/${beachSlug}/media/${item.id}`}
                className="group block overflow-hidden border border-zinc-200 bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
              >
                <div className="relative aspect-square">
                  {item.mediaType === "video" ? (
                    <video
                      src={item.publicUrl}
                      className="h-full w-full object-cover"
                      muted
                      playsInline
                      preload="metadata"
                      aria-label={`Video by ${item.photographerDisplayName}`}
                    />
                  ) : (
                    // Signed URL is short-lived; detail page remints on open.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.publicUrl}
                      alt={`Photo by ${item.photographerDisplayName}`}
                      className="h-full w-full object-cover transition group-hover:opacity-95"
                      loading="lazy"
                    />
                  )}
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
