import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicGallery } from "@/components/public-gallery";
import { getBeachBySlug, getBeachSlugs } from "@/data/beaches";
import { listPublicGalleryForBeach } from "@/lib/media/gallery";

type BeachPageProps = {
  params: Promise<{ slug: string }>;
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

export default async function BeachDetailPage({ params }: BeachPageProps) {
  const { slug } = await params;
  const beach = getBeachBySlug(slug);

  if (!beach) {
    notFound();
  }

  const gallery = await listPublicGalleryForBeach(slug);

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
        <p>
          <Link
            href={`/rankings/surfhero?beach=${encodeURIComponent(slug)}`}
            className="text-sm font-medium text-zinc-900 underline-offset-4 hover:underline"
          >
            SurfHero rankings for this beach
          </Link>
        </p>
      </header>

      <div className="mt-10 space-y-10">
        <PublicGallery
          beachName={beach.name}
          beachSlug={slug}
          result={gallery}
        />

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
            Spot pages show public beach context and moderated public media only.
            They do not show live user location, private visit evidence, exact
            session times, unpublished photographer uploads, or private Your
            Footage candidates. Beach/time overlap alone never makes private
            media public.
          </p>
        </section>

        <p>
          <Link
            href="/photographers"
            className="text-sm font-medium text-zinc-900 underline-offset-4 hover:underline"
          >
            Photographers: open dashboard entry
          </Link>
        </p>
      </div>
    </main>
  );
}
