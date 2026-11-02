import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MediaReportForm } from "@/components/media-report-form";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { getBeachBySlug } from "@/data/beaches";
import { getPublicGalleryItem } from "@/lib/media/gallery";
import { createClient } from "@/lib/supabase/server";

type MediaDetailProps = {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<{ report?: string }>;
};

export async function generateMetadata({
  params,
}: MediaDetailProps): Promise<Metadata> {
  const { slug, id } = await params;
  const beach = getBeachBySlug(slug);
  const result = await getPublicGalleryItem(id);
  if (!beach || !result.ok) {
    return { title: "Media" };
  }
  return {
    title: `${result.item.mediaType === "video" ? "Video" : "Photo"} · ${beach.name}`,
    description: `Approved public media at ${beach.name} by ${result.item.photographerDisplayName}.`,
  };
}

function formatCaptureDate(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export default async function PublicMediaDetailPage({
  params,
  searchParams,
}: MediaDetailProps) {
  const { slug, id } = await params;
  const query = await searchParams;
  const beach = getBeachBySlug(slug);
  if (!beach) notFound();

  const result = await getPublicGalleryItem(id);
  if (!result.ok) {
    return (
      <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-10 sm:px-6 sm:py-14">
        <p className="text-sm text-zinc-500">
          <Link href={`/beaches/${slug}`} className="hover:underline">
            ← {beach.name}
          </Link>
        </p>
        <StatePanel variant="error" title="Media unavailable" description={result.message} />
      </main>
    );
  }

  if (result.item.beachSlug !== slug) {
    notFound();
  }

  const item = result.item;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const showReport = query.report === "1";
  const returnTo = `/beaches/${slug}/media/${id}`;

  return (
    <main className="mx-auto w-full max-w-3xl space-y-8 px-4 py-10 sm:px-6 sm:py-14">
      <p className="text-sm text-zinc-500">
        <Link href="/beaches" className="hover:underline">
          Beaches
        </Link>
        <span aria-hidden className="mx-2">
          /
        </span>
        <Link href={`/beaches/${slug}`} className="hover:underline">
          {beach.name}
        </Link>
        <span aria-hidden className="mx-2">
          /
        </span>
        <span>Media</span>
      </p>

      <header className="space-y-2 border-b border-zinc-200 pb-6">
        <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
          Approved public {item.mediaType}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-3xl">
          {beach.name}
        </h1>
        <p className="text-sm text-zinc-600">
          Photo credit:{" "}
          <span className="font-medium text-zinc-900">
            {item.photographerDisplayName}
          </span>
          <span aria-hidden className="mx-2">
            ·
          </span>
          Capture date {formatCaptureDate(item.captureLocalDate)}
        </p>
      </header>

      <figure className="overflow-hidden border border-zinc-200 bg-zinc-100">
        {item.mediaType === "video" ? (
          <video
            src={item.publicUrl}
            controls
            className="max-h-[70vh] w-full bg-black"
            preload="metadata"
          >
            Your browser does not support video playback.
          </video>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.publicUrl}
            alt={`Approved public photo at ${beach.name} by ${item.photographerDisplayName}`}
            className="mx-auto max-h-[70vh] w-full object-contain"
          />
        )}
        <figcaption className="border-t border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-500">
          Moderated public gallery item. Private inbox candidates are never shown
          on this page.
        </figcaption>
      </figure>

      <div className="flex flex-wrap gap-3">
        <Link href={`/beaches/${slug}`} className={secondaryButtonClass}>
          Back to beach
        </Link>
        {user ? (
          showReport ? null : (
            <Link
              href={`${returnTo}?report=1`}
              className={secondaryButtonClass}
            >
              Report content
            </Link>
          )
        ) : (
          <Link
            href={`/sign-in?next=${encodeURIComponent(`${returnTo}?report=1`)}`}
            className={secondaryButtonClass}
          >
            Sign in to report
          </Link>
        )}
      </div>

      {user && showReport ? (
        <MediaReportForm mediaId={item.id} returnTo={returnTo} />
      ) : null}
    </main>
  );
}
