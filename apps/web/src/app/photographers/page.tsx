import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Photographers",
  description:
    "Entry point for the future BeachHero photographer dashboard and Surf Drop uploads.",
};

export default function PhotographersPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <div className="max-w-2xl space-y-4">
        <p className="text-sm font-semibold tracking-wide text-zinc-500">
          BeachHero photographers
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
          Dashboard entry
        </h1>
        <p className="text-base leading-7 text-zinc-600">
          This is the public doorway to the future photographer workspace:
          sign-in, Surf Drop uploads, and publish controls. Authentication and
          upload pipelines are intentionally not implemented yet.
        </p>
      </div>

      <section className="mt-10 grid gap-4 md:grid-cols-2">
        <article className="border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-zinc-900">Coming next</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-600">
            <li>Secure sign-in for photographers</li>
            <li>Single and bulk Surf Drop uploads</li>
            <li>Publish public galleries per beach</li>
          </ul>
        </article>
        <article className="border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-zinc-900">Not on web</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-600">
            <li>Background GPS / geofencing (native app only)</li>
            <li>Private match candidates or unpublished media</li>
            <li>Payments and claim checkout</li>
          </ul>
        </article>
      </section>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-center">
        <button
          type="button"
          disabled
          className="inline-flex cursor-not-allowed items-center justify-center rounded-md bg-zinc-300 px-5 py-3 text-sm font-medium text-zinc-600"
          aria-disabled="true"
          title="Authentication arrives in a later issue"
        >
          Sign in (coming soon)
        </button>
        <Link
          href="/beaches"
          className="inline-flex items-center justify-center rounded-md border border-zinc-300 bg-white px-5 py-3 text-sm font-medium text-zinc-900 hover:bg-zinc-100"
        >
          Browse beaches meanwhile
        </Link>
      </div>

      <p className="mt-6 max-w-2xl text-sm leading-6 text-zinc-500">
        Route reserved: <code className="font-mono text-zinc-700">/photographers</code>.
        Wire auth and dashboard UI here without changing public beach routes.
      </p>
    </main>
  );
}
