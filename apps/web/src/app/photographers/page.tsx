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
          Studio entry
        </h1>
        <p className="text-base leading-7 text-zinc-600">
          Sign in with an email one-time code, then manage Surf Drops and
          uploads in Studio. Media starts private; choose Publish to share your
          uploads publicly. This product is still in development — not a public
          production launch.
        </p>
      </div>

      <section className="mt-10 grid gap-4 md:grid-cols-2">
        <article className="border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-zinc-900">Available now</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-600">
            <li>Email-code sign-in with one account (no role choice)</li>
            <li>Surf Drop create/edit and private media uploads</li>
            <li>Manually entered capture beach and date (time optional), separate from upload time</li>
            <li>Bulk upload queue for larger capture sets</li>
          </ul>
        </article>
        <article className="border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-zinc-900">Not on web yet</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-600">
            <li>Automatic footage matching engine</li>
          </ul>
        </article>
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
        Owner-controlled publication is the intended rule; legacy publication
        paths still need enforcement updates. You can withdraw publications
        made through Studio; full media removal is not yet available.
        Signed-in users can report public media. A report alone does not
        remove it. Moderator takedown should require a verified policy
        violation; that enforcement is not yet implemented.
      </p>
    </main>
  );
}
