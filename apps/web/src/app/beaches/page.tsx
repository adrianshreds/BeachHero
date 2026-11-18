import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BeachCard } from "@/components/beach-card";
import { EmptyState } from "@/components/empty-state";
import { getAllBeaches } from "@/data/beaches";
import { resolvePublicBeachSearch } from "@/lib/media/public-search";

export const metadata: Metadata = {
  title: "Beaches",
  description:
    "Directory of BeachHero-supported surf spots. Sample public data only.",
};

type BeachesPageProps = {
  searchParams: Promise<{ beach?: string | string[]; captureDate?: string | string[] }>;
};

export default async function BeachesPage({ searchParams }: BeachesPageProps) {
  const query = await searchParams;
  const search = resolvePublicBeachSearch({ beach: query.beach, captureDate: query.captureDate });
  if (search.kind === "redirect") redirect(search.href);

  const beaches = getAllBeaches();
  const { values, errors } = search;

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <div className="max-w-2xl space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
          Surf beach directory
        </h1>
        <p className="text-base leading-7 text-zinc-600">
          Supported spots for BeachHero development. This list is static sample
          data for layout and routing — not a live production directory. It never
          includes private visits, GPS trails, or real-time attendance.
        </p>
      </div>

      {beaches.length === 0 ? (
        <div className="mt-10">
          <EmptyState
            title="No beaches listed"
            description="The sample catalog is empty. Add temporary beach records in src/data/beaches.ts while building."
          />
        </div>
      ) : (
        <>
          <form
            method="get"
            action="/beaches"
            role="search"
            aria-label="Find public media by beach and capture date"
            className="mt-8 flex flex-wrap items-end gap-3 border border-zinc-200 bg-white p-4"
          >
            <div className="space-y-1">
              <label htmlFor="search-beach" className="block text-sm font-medium">
                Beach
              </label>
              <select
                id="search-beach"
                name="beach"
                required
                defaultValue={values.beach}
                aria-invalid={errors.beach ? true : undefined}
                aria-describedby={errors.beach ? "search-beach-error" : undefined}
                className="border border-zinc-300 bg-white px-3 py-2"
              >
                <option value="" disabled>
                  Choose a beach
                </option>
                {beaches.map((beach) => (
                  <option key={beach.id} value={beach.slug}>
                    {beach.name}
                  </option>
                ))}
              </select>
              {errors.beach ? (
                <p id="search-beach-error" role="alert" className="text-sm text-red-800">
                  {errors.beach}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <label htmlFor="search-capture-date" className="block text-sm font-medium">
                Capture date (beach local, optional)
              </label>
              <input
                id="search-capture-date"
                name="captureDate"
                type="date"
                defaultValue={values.captureDate}
                aria-invalid={errors.captureDate ? true : undefined}
                aria-describedby={errors.captureDate ? "search-capture-date-error" : undefined}
                className="border border-zinc-300 px-3 py-2"
              />
              {errors.captureDate ? (
                <p id="search-capture-date-error" role="alert" className="text-sm text-red-800">
                  {errors.captureDate}
                </p>
              ) : null}
            </div>
            <button type="submit" className="border border-zinc-900 px-4 py-2 text-sm font-medium">
              Search public media
            </button>
          </form>

          <div className="mt-10 grid gap-4 sm:grid-cols-2">
            {beaches.map((beach) => (
              <BeachCard key={beach.id} beach={beach} />
            ))}
          </div>
        </>
      )}
    </main>
  );
}
