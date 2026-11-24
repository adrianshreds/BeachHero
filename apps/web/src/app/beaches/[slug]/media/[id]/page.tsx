import type { Metadata } from "next";
import Link from "next/link";
import { PublicMediaPreview } from "@/components/public-media-preview";
import { notFound } from "next/navigation";
import { MediaReportForm } from "@/components/media-report-form";
import { MediaShaka } from "@/components/media-shaka";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { getBeachBySlug } from "@/data/beaches";
import { getPublicGalleryItem } from "@/lib/media/gallery";
import { getMediaShakaSummary } from "@/lib/media/shakas";
import { isShakaMember } from "@/lib/media/shaka-summary";
import { SIMPLE_MVP_FEATURES } from "@/lib/simple-mvp";
import { isRetryablePublicMediaFailure } from "@/lib/media/public-media-failure";
import { gallerySearchQuery, publicMediaNavigation } from "@/lib/media/public-navigation";
import { appendSafeNext, safeRedirectPath } from "@/lib/auth/safe-redirect";
import { createClient } from "@/lib/supabase/server";

type MediaDetailProps = {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<{ report?: string | string[]; captureDate?: string | string[]; page?: string | string[] }>;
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
    description: `Published public media at ${beach.name} by ${result.item.photographerDisplayName}.`,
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
  const navigation = publicMediaNavigation(slug, id, query.captureDate, query.page);
  const beach = getBeachBySlug(slug);
  if (!beach) notFound();

  const result = await getPublicGalleryItem(id);
  if (!result.ok) {
    // Retry only a temporary lookup failure: same beach and media id through a
    // native GET, carrying only the validated search context (captureDate and
    // gallery page). report and any other parameter are always dropped.
    const retryAction = navigation.detailHref.split("?")[0];
    const retryable = isRetryablePublicMediaFailure(result);
    const retryFields: [string, string][] = retryable
      ? [...gallerySearchQuery(query.captureDate, query.page).entries()]
      : [];
    return (
      <main className="mx-auto w-full min-w-0 max-w-3xl break-words space-y-6 px-4 py-10 sm:px-6 sm:py-14">
        <p className="text-sm text-zinc-500">
          <Link href={navigation.beachHref} className="inline-flex min-h-11 items-center hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900">
            ← {beach.name}
          </Link>
        </p>
        <StatePanel
          variant="error"
          titleAs="h1"
          title="Media unavailable"
          description={result.message}
          action={
            <div className="flex flex-wrap gap-3">
              {retryable ? (
                <form action={retryAction} method="get">
                  {retryFields.map(([name, value]) => (
                    <input key={name} type="hidden" name={name} value={value} />
                  ))}
                  <button type="submit" className={secondaryButtonClass}>
                    Try again
                  </button>
                </form>
              ) : null}
              <Link href={navigation.beachHref} className={secondaryButtonClass}>
                Back to search results
              </Link>
            </div>
          }
        />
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
  const returnTo = navigation.detailHref;
  // HERO-81: the shaka panel is optional; viewing never depends on it.
  // TES simple MVP: hidden (no lookup) unless the flag is turned back on.
  const shakaSummary = SIMPLE_MVP_FEATURES.shakas ? await getMediaShakaSummary(item.id) : null;

  return (
    <main className="mx-auto w-full min-w-0 max-w-3xl break-words space-y-8 px-4 py-10 sm:px-6 sm:py-14">
      <p className="text-sm text-zinc-500">
        <Link href="/beaches" className="inline-flex min-h-11 items-center hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900">
          Beaches
        </Link>
        <span aria-hidden className="mx-2">
          /
        </span>
        <Link href={navigation.beachHref} className="inline-flex min-h-11 items-center hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900">
          {beach.name}
        </Link>
        <span aria-hidden className="mx-2">
          /
        </span>
        <span>Media</span>
      </p>

      <header className="space-y-2 border-b border-zinc-200 pb-6">
        <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
          Published public {item.mediaType}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-3xl">
          {beach.name}
        </h1>
        <p className="text-sm text-zinc-600">
          {item.mediaType === "video" ? "Video credit:" : "Photo credit:"}{" "}
          <span className="font-medium text-zinc-900">
            {item.photographerDisplayName}
          </span>
          <span aria-hidden className="mx-2">
            ·
          </span>
          Capture date {formatCaptureDate(item.captureLocalDate)}
        </p>
      </header>

      <figure className="min-w-0 max-w-full overflow-hidden border border-zinc-200 bg-zinc-100">
        <PublicMediaPreview
          key={`${item.id}:${item.mediaType}:${item.publicUrl}`}
          src={item.publicUrl}
          mediaType={item.mediaType}
          description={`Published public ${item.mediaType} at ${beach.name} by ${item.photographerDisplayName} on ${formatCaptureDate(item.captureLocalDate)}`}
        />
        <figcaption className="border-t border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-500">
          Published public gallery item. Private inbox candidates are never shown
          on this page.
        </figcaption>
      </figure>

      {shakaSummary ? (
        <MediaShaka
          mediaId={item.id}
          initialSummary={shakaSummary}
          signedIn={isShakaMember(user)}
          signInHref={appendSafeNext("/sign-in", safeRedirectPath(navigation.detailHref))}
        />
      ) : null}

      <div className="flex flex-wrap gap-3">
        <Link href={navigation.beachHref} className={secondaryButtonClass}>
          Back to search results
        </Link>
        {user ? (
          showReport ? null : (
            <Link
              href={navigation.reportHref}
              className={secondaryButtonClass}
            >
              Report content
            </Link>
          )
        ) : (
          <Link
            href={appendSafeNext("/sign-in", safeRedirectPath(navigation.reportHref))}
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
