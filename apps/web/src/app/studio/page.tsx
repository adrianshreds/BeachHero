import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { primaryButtonClass } from "@/components/ui-links";
import { fetchUserRoles } from "@/lib/auth/profile";
import { getOwnBeachHeroPoints } from "@/lib/beachhero/rankings";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Studio" };

const FIRST_RUN = [
  {
    step: "1",
    href: "/studio/drops/new",
    title: "Create a Surf Drop",
    body: "Pick a beach and the capture window for your shoot.",
  },
  {
    step: "2",
    href: "/studio/upload",
    title: "Upload",
    body: "Add photos or video. Uploads stay private until moderated.",
  },
  {
    step: "3",
    href: "/studio/drops",
    title: "Share the link",
    body: "Send surfers a drop link so they can find their footage.",
  },
] as const;

const TOOLS = [
  { href: "/studio/upload", title: "Upload", body: "Single private photo or video." },
  {
    href: "/studio/upload/bulk",
    title: "Bulk",
    body: "Queue many files with progress and retries.",
  },
  {
    href: "/studio/drops",
    title: "Drops",
    body: "Surf Drops by beach and capture window.",
  },
  {
    href: "/studio/media",
    title: "Media",
    body: "Your private library and moderation status.",
  },
  {
    href: "/studio/claims",
    title: "Claims",
    body: "Review “That’s me” requests on your footage.",
  },
] as const;

export default async function StudioHomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const roles = user ? await fetchUserRoles(supabase, user.id) : [];
  const ownPoints = user ? await getOwnBeachHeroPoints() : null;
  const activeOwn =
    ownPoints?.ok
      ? ownPoints.points.filter((row) => row.status === "active")
      : [];

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Photographer"
        title="BeachHero studio"
        description="Create a Surf Drop, upload privately, then share the link. Public galleries only show moderated media."
        actions={
          <Link href="/studio/drops/new" className={primaryButtonClass}>
            Create a Surf Drop
          </Link>
        }
      />

      <section aria-labelledby="first-run-heading" className="space-y-4">
        <h2
          id="first-run-heading"
          className="text-lg font-semibold text-zinc-900"
        >
          Get started
        </h2>
        <ol className="grid gap-3 sm:grid-cols-3">
          {FIRST_RUN.map((item) => (
            <li
              key={item.step}
              className="border border-zinc-200 bg-white p-4"
            >
              <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                Step {item.step}
              </p>
              <h3 className="mt-1 text-base font-semibold text-zinc-900">
                <Link href={item.href} className="hover:underline">
                  {item.title}
                </Link>
              </h3>
              <p className="mt-1 text-sm leading-6 text-zinc-600">{item.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="tools-heading" className="space-y-3">
        <h2 id="tools-heading" className="text-lg font-semibold text-zinc-900">
          Tools
        </h2>
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {TOOLS.map((tool) => (
            <li key={tool.href}>
              <Link
                href={tool.href}
                className="flex min-h-11 flex-col justify-center gap-0.5 px-4 py-3 hover:bg-zinc-50 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="font-medium text-zinc-900">{tool.title}</span>
                <span className="text-sm text-zinc-600">{tool.body}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3" aria-labelledby="own-beachhero-points">
        <h2
          id="own-beachhero-points"
          className="text-lg font-semibold text-zinc-900"
        >
          Your BeachHero points
        </h2>
        <p className="text-sm text-zinc-500">
          One point for each surfer you verify, per beach and day.
        </p>
        {ownPoints && !ownPoints.ok ? (
          <p className="text-sm text-zinc-600">{ownPoints.message}</p>
        ) : activeOwn.length === 0 ? (
          <p className="text-sm text-zinc-600">
            No active connection points yet. Points appear after you independently
            verify a surfer claim.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-100 border border-zinc-200 bg-white text-sm">
            {activeOwn.slice(0, 8).map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-zinc-800"
              >
                <span>
                  {row.beachName}
                  <span className="text-zinc-500"> · {row.captureLocalDate}</span>
                </span>
                <span className="tabular-nums text-zinc-500">
                  {row.monthStart.slice(0, 7)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ul className="flex flex-col gap-2 text-sm text-zinc-600">
        {roles.includes("surfer") ? (
          <li>
            <Link className="font-medium underline underline-offset-2" href="/app">
              Switch to surfer home
            </Link>
          </li>
        ) : null}
      </ul>
      <p className="text-sm text-zinc-500">
        See the public{" "}
        <Link href="/rankings/beachhero" className="underline underline-offset-2">
          BeachHero rankings
        </Link>
        .
      </p>
    </div>
  );
}
