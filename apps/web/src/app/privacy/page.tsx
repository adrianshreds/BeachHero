import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = {
  title: "Privacy",
  description: "Provisional BeachHero privacy summary for the web MVP.",
};

export default function PrivacyPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-12 space-y-8">
      <PageHeader
        eyebrow="BeachHero"
        title="Privacy"
        description="Provisional summary for the web MVP. This is not a final legal policy."
      />
      <section aria-labelledby="privacy-principles" className="max-w-2xl space-y-3">
        <h2 id="privacy-principles" className="text-lg font-semibold text-zinc-900">
          Principles we build to
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-600">
          <li>No live attendance, real-time location, or public GPS trails.</li>
          <li>
            Session logging and hour tracking are not part of this MVP. The web
            app does not track you in the background.
          </li>
          <li>
            Photos and clips appear in public discovery only after the
            photographer publishes them. Shared invite links open a
            beach&apos;s public gallery and never unlock private media.
          </li>
          <li>
            SurfHero rankings are not part of this MVP. Historical private
            session records are not displayed.
          </li>
          <li>
            Footage matching and identity claims are not part of this MVP.
          </li>
        </ul>
      </section>
      <section aria-labelledby="privacy-status" className="max-w-2xl space-y-3">
        <h2 id="privacy-status" className="text-lg font-semibold text-zinc-900">
          Status
        </h2>
        <p className="text-sm leading-6 text-zinc-600">
          Account, data retention, and deletion details will be finalized
          before any pilot. The public beach directory still uses development
          sample spots; studio beaches come from live Supabase
          where configured.
        </p>
      </section>
      <p>
        <Link href="/" className="text-sm font-medium text-zinc-900 underline underline-offset-2">
          Back to home
        </Link>
      </p>
    </main>
  );
}
