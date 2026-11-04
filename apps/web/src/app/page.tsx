import Link from "next/link";
import { BeachCard } from "@/components/beach-card";
import { getActiveBeaches } from "@/data/beaches";

export default function HomePage() {
  const featured = getActiveBeaches().slice(0, 3);

  return (
    <main>
      <section className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-14 sm:px-6 sm:py-20">
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-zinc-900 sm:text-5xl">
            Find your surf media. Photographers keep the credit.
          </h1>
          <p className="max-w-2xl text-base leading-7 text-zinc-600 sm:text-lg">
            Connect with local surf photographers, find shots of your session,
            and keep private footage private until you both agree.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Link
              href="/beaches"
              className="inline-flex min-h-11 items-center justify-center rounded-md bg-zinc-900 px-5 py-3 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
            >
              Browse beaches
            </Link>
            <Link
              href="/sign-in"
              className="inline-flex min-h-11 items-center justify-center rounded-md border border-zinc-300 bg-white px-5 py-3 text-sm font-medium text-zinc-900 hover:bg-zinc-100"
            >
              Sign in
            </Link>
          </div>
        </div>
      </section>

      <section className="mx-auto grid max-w-5xl gap-10 px-4 py-12 sm:px-6 lg:grid-cols-2">
        <div className="space-y-3">
          <h2 className="text-xl font-semibold text-zinc-900">For surfers</h2>
          <p className="text-sm leading-6 text-zinc-600">
            Find photos of your last surf and log self-reported sessions for
            SurfHero rankings.
          </p>
        </div>
        <div className="space-y-3">
          <h2 className="text-xl font-semibold text-zinc-900">
            For photographers
          </h2>
          <p className="text-sm leading-6 text-zinc-600">
            Share Surf Drops from Studio and earn BeachHero credit when surfers
            claim your shots.
          </p>
        </div>
      </section>

      <section className="border-t border-zinc-200 bg-white">
        <div className="mx-auto max-w-5xl space-y-6 px-4 py-12 sm:px-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-zinc-900">
                Beaches
              </h2>
            </div>
            <Link
              href="/beaches"
              className="inline-flex min-h-11 items-center text-sm font-medium text-zinc-900 underline-offset-4 hover:underline"
            >
              Full directory
            </Link>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {featured.map((beach) => (
              <BeachCard key={beach.id} beach={beach} />
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
