import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicGallery } from "@/components/public-gallery";
import { getBeachBySlug, getBeachSlugs } from "@/data/beaches";
import { isValidCaptureLocalDate, listPublicGalleryForBeach, type PublicGalleryResult } from "@/lib/media/gallery";
import { PUBLIC_GALLERY_MAX_PAGE, PUBLIC_GALLERY_PAGE_SIZE, parseGalleryPage } from "@/lib/media/public-navigation";

type BeachPageProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ captureDate?: string | string[]; page?: string | string[] }>;
};

export async function generateStaticParams() {
  return getBeachSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: BeachPageProps): Promise<Metadata> {
  const { slug } = await params;
  const beach = getBeachBySlug(slug);

  if (!beach) {
    return { title: "Beach not found" };
  }

  return {
    title: beach.name,
    description: beach.summary,
  };
}

export default async function BeachDetailPage({ params, searchParams }: BeachPageProps) {
  const { slug } = await params;
  const beach = getBeachBySlug(slug);

  if (!beach) {
    notFound();
  }

  const { captureDate, page: pageParam } = await searchParams;
  // A single empty value means "no date filter", matching the beach search entry.
  const dateOmitted = captureDate === undefined || captureDate === "";
  const dateError = !dateOmitted && !isValidCaptureLocalDate(captureDate);
  const selectedDate = isValidCaptureLocalDate(captureDate) ? captureDate : undefined;
  const page = parseGalleryPage(pageParam);
  // Invalid input is a field error, not a gallery outage: no query and no outage panel.
  // One extra row tells us whether a next page exists without a count query.
  const fetched: PublicGalleryResult | null = dateError
    ? null
    : await listPublicGalleryForBeach(slug, {
        captureLocalDate: selectedDate,
        offset: (page - 1) * PUBLIC_GALLERY_PAGE_SIZE,
        limit: PUBLIC_GALLERY_PAGE_SIZE + 1,
      });
  // Never link past the last addressable page: page MAX+1 would parse back to page 1.
  const hasNextPage = !!fetched?.ok && fetched.items.length > PUBLIC_GALLERY_PAGE_SIZE && page < PUBLIC_GALLERY_MAX_PAGE;
  const gallery: PublicGalleryResult | null = fetched?.ok
    ? { ok: true, items: fetched.items.slice(0, PUBLIC_GALLERY_PAGE_SIZE) }
    : fetched;

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <p className="text-sm text-zinc-500">
        <Link href="/beaches" className="hover:text-zinc-800 hover:underline">
          Beaches
        </Link>
        <span aria-hidden className="mx-2">
          /
        </span>
        <span>{beach.name}</span>
      </p>

      <header className="mt-4 space-y-4 border-b border-zinc-200 pb-8">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
            {beach.name}
          </h1>
          <span
            className={[
              "rounded-full px-2.5 py-1 text-xs font-medium",
              beach.status === "active"
                ? "bg-emerald-50 text-emerald-800"
                : "bg-amber-50 text-amber-800",
            ].join(" ")}
          >
            {beach.status === "active" ? "Supported" : "Coming soon"}
          </span>
        </div>
        <p className="text-sm text-zinc-500">
          {beach.region} · {beach.country}
        </p>
        <p className="max-w-3xl text-base leading-7 text-zinc-600">
          {beach.summary}
        </p>
        <ul className="flex flex-wrap gap-2">
          {beach.highlights.map((item) => (
            <li
              key={item}
              className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs text-zinc-600"
            >
              {item}
            </li>
          ))}
        </ul>
      </header>

      <div className="mt-10 space-y-10">
        <form method="get" action={`/beaches/${slug}`} className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label htmlFor="capture-date" className="block text-sm font-medium">
              Capture date (beach local)
            </label>
            <input
              id="capture-date" name="captureDate" type="date" required
              defaultValue={selectedDate ?? ""}
              aria-invalid={dateError || undefined}
              aria-describedby={dateError ? "capture-date-error" : undefined}
              className="border border-zinc-300 px-3 py-2"
            />
            {dateError ? <p id="capture-date-error" role="alert" className="text-sm text-red-800">Choose one valid capture date in YYYY-MM-DD format.</p> : null}
          </div>
          <button type="submit" className="border border-zinc-900 px-4 py-2 text-sm font-medium">Filter public media</button>
          <Link href={`/beaches/${slug}`} className="px-2 py-2 text-sm underline">Clear date filter</Link>
        </form>
        {gallery ? (
          <PublicGallery
            beachName={beach.name}
            beachSlug={slug}
            captureLocalDate={selectedDate}
            page={page}
            hasNextPage={hasNextPage}
            result={gallery}
          />
        ) : null}

        <section
          aria-labelledby="privacy-heading"
          className="border border-zinc-200 bg-white p-5"
        >
          <h2
            id="privacy-heading"
            className="text-base font-semibold text-zinc-900"
          >
            Privacy on this page
          </h2>
          <p className="mt-2 text-sm leading-6 text-zinc-600">
            Spot pages show public beach context and published photos and videos.
            They do not show live user location, private visit evidence, exact
            session times, or unpublished uploads. Signed-in users can report
            public media. A report alone does not remove it. Moderator takedown
            should require a verified policy violation; that enforcement is not
            yet implemented.
          </p>
        </section>

        <p>
          <Link
            href="/photographers"
            className="text-sm font-medium text-zinc-900 underline-offset-4 hover:underline"
          >
            Open Studio entry
          </Link>
        </p>
      </div>
    </main>
  );
}
