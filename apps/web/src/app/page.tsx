import Link from "next/link";
import { BeachCard } from "@/components/beach-card";
import { BrandMark } from "@/components/brand-mark";
import { getActiveBeaches } from "@/data/beaches";

export default function HomePage() {
  const featured = getActiveBeaches().slice(0, 3);

  return (
    <main>
      <section className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-14 sm:px-6 sm:py-20">
          <div className="flex items-center gap-3">
            <BrandMark size={56} priority />
            <p className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-3xl">
              BeachHero
            </p>
          </div>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-zinc-900 sm:text-5xl">
            Find your surf media. Photographers keep the credit.
          </h1>
          <p className="max-w-2xl text-base leading-7 text-zinc-600 sm:text-lg">
            BeachHero connects local surfers and surf photographers. On the web
            MVP, surfers log sessions manually — self-reported, not
            GPS-verified. Photographers manage Surf Drops and uploads; private
            footage stays private until explicitly authorized. Native geofencing
            is a future option, not available here.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Link
              href="/beaches"
              className="inline-flex items-center justify-center rounded-md bg-zinc-900 px-5 py-3 text-sm font-medium text-zinc-50 hover:bg-zinc-800"
            >
              Browse beaches
            </Link>
            <Link
              href="/sign-in"
              className="inline-flex items-center justify-center rounded-md border border-zinc-300 bg-white px-5 py-3 text-sm font-medium text-zinc-900 hover:bg-zinc-100"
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
            Log self-reported surf sessions in the browser, then confirm whether
            you surfed. SurfHero hours only count after moderator eligibility
            review — never from a find-footage request alone. Private Your
            Footage candidates appear only after photographer authorization.
          </p>
        </div>
        <div className="space-y-3">
          <h2 className="text-xl font-semibold text-zinc-900">
            For photographers
          </h2>
          <p className="text-sm leading-6 text-zinc-600">
            Sign in to Studio to create Surf Drops, upload media to private
            storage, and wait for moderation before anything becomes public.
            Beach/time overlap never auto-publishes private media or verifies
            identity.
          </p>
        </div>
      </section>

      <section className="border-t border-zinc-200 bg-white">
        <div className="mx-auto max-w-5xl space-y-6 px-4 py-12 sm:px-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight text-zinc-900">
                Supported sample beaches
              </h2>
              <p className="mt-1 text-sm text-zinc-500">
                Development sample catalog for layout and routing. Not a live
                production directory.
              </p>
            </div>
            <Link
              href="/beaches"
              className="text-sm font-medium text-zinc-900 underline-offset-4 hover:underline"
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
