import type { Metadata } from "next";
import Link from "next/link";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = {
  title: "Photographers",
  description:
    "BeachHero photographer Studio entry for Surf Drops, uploads, and attribution.",
};

export default function PhotographersPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <div className="max-w-2xl space-y-4">
        <p className="text-sm font-semibold tracking-wide text-zinc-500">
          BeachHero photographers
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
          Studio
        </h1>
        <p className="text-base leading-7 text-zinc-600">
          Sign in with an email code, create Surf Drops, upload media, and share
          a link with surfers. Uploads stay private until moderated for the
          public gallery.
        </p>
      </div>

      <section className="mt-10 max-w-2xl space-y-3">
        <h2 className="text-lg font-semibold text-zinc-900">What you can do</h2>
        <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-600">
          <li>Email-code sign-in and photographer onboarding</li>
          <li>Create Surf Drops and upload private media</li>
          <li>Bulk upload for larger capture sets</li>
          <li>Share drop links so surfers can find their footage</li>
        </ul>
      </section>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-center">
        <Link href="/sign-in?next=/studio" className={primaryButtonClass}>
          Sign in to Studio
        </Link>
        <Link href="/beaches" className={secondaryButtonClass}>
          Browse beaches
        </Link>
      </div>

      <p className="mt-6 max-w-2xl text-sm leading-6 text-zinc-500">
        Surfers only see private footage after you approve a share. Beach and
        time overlap alone never publishes your media.
      </p>
    </main>
  );
}
