import Link from "next/link";
import { BeachCard } from "@/components/beach-card";
import { BrandMark } from "@/components/brand-mark";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import type { Beach } from "@/data/beaches";

type MarketingHomeProps = {
  sampleBeaches: readonly Beach[];
};

const steps = [
  {
    title: "Pick a beach and a day",
    body: "Browse published surf photos and short videos by beach and date. No account needed to look.",
  },
  {
    title: "Upload what you shot",
    body: "Anyone with a camera can contribute. Sign in with an email code, and choose the beach and capture date. Exact time is optional.",
  },
  {
    title: "Publish when you’re ready",
    body: "Choose Publish in Studio to share your uploads on the beach and date pages, with your name credited.",
  },
] as const;

export function MarketingHome({ sampleBeaches }: MarketingHomeProps) {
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
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance text-zinc-900 sm:text-5xl">
            Surf photos and videos, found by beach and date.
          </h1>
          <p className="max-w-2xl text-base leading-7 text-zinc-600 sm:text-lg">
            Surfed somewhere and wondering if anyone caught it? Open BeachHero,
            pick the beach and the day, and look through what people shooting
            from the sand have shared.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Link href="/beaches" className={`${primaryButtonClass} min-h-11`}>
              Open BeachHero
            </Link>
            <Link
              href="/sign-in?next=/studio"
              className={`${secondaryButtonClass} min-h-11`}
            >
              Upload your surf media
            </Link>
          </div>
        </div>
      </section>

      <section
        aria-labelledby="how-it-works"
        className="mx-auto max-w-5xl px-4 py-12 sm:px-6 sm:py-16"
      >
        <h2
          id="how-it-works"
          className="text-2xl font-semibold tracking-tight text-zinc-900"
        >
          How it works
        </h2>
        <ol className="mt-6 grid gap-8 md:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.title} className="space-y-2">
              <p className="text-sm font-medium text-zinc-500">
                Step {index + 1}
              </p>
              <h3 className="text-lg font-semibold text-zinc-900">
                {step.title}
              </h3>
              <p className="text-sm leading-6 text-zinc-600">{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {sampleBeaches.length > 0 ? (
        <section
          aria-labelledby="sample-beaches"
          className="border-t border-zinc-200 bg-white"
        >
          <div className="mx-auto max-w-5xl space-y-6 px-4 py-12 sm:px-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2
                  id="sample-beaches"
                  className="text-2xl font-semibold tracking-tight text-zinc-900"
                >
                  Sample beaches
                </h2>
                <p className="mt-1 text-sm text-zinc-500">
                  Development sample catalog for layout and routing. Not a live
                  production directory.
                </p>
              </div>
              <Link
                href="/beaches"
                className="inline-flex min-h-11 items-center text-sm font-medium text-zinc-900 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900"
              >
                All beaches
              </Link>
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              {sampleBeaches.map((beach) => (
                <BeachCard key={beach.id} beach={beach} />
              ))}
            </div>
          </div>
        </section>
      ) : null}
    </main>
  );
}
