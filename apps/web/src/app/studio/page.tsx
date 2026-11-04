import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { primaryButtonClass } from "@/components/ui-links";
import { fetchUserRoles } from "@/lib/auth/profile";
import { getOwnBeachHeroPoints } from "@/lib/beachhero/rankings";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Studio" };

const SECTIONS = [
  {
    href: "/studio/upload",
    title: "Upload",
    body: "Add a single private photo or video with beach-local capture time.",
  },
  {
    href: "/studio/upload/bulk",
    title: "Bulk upload",
    body: "Drag-and-drop queue with per-file progress and retries.",
  },
  {
    href: "/studio/drops",
    title: "Drops",
    body: "Create and manage Surf Drops by beach and capture window.",
  },
  {
    href: "/studio/media",
    title: "Media",
    body: "Browse your private library and moderation status.",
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
        description="Upload private media and manage Surf Drops. Public gallery appearance always requires moderation. Account security lives under role-neutral settings."
        actions={
          <Link href="/studio/upload" className={primaryButtonClass}>
            Upload media
          </Link>
        }
      />
      <ul className="grid gap-4 sm:grid-cols-2">
        {SECTIONS.map((section) => (
          <li key={section.href} className="border border-zinc-200 bg-white p-5">
            <h2 className="text-lg font-semibold text-zinc-900">
              <Link href={section.href} className="hover:underline">
                {section.title}
              </Link>
            </h2>
            <p className="mt-2 text-sm leading-6 text-zinc-600">
              {section.body}
            </p>
          </li>
        ))}
      </ul>

      <section className="space-y-3" aria-labelledby="own-beachhero-points">
        <h2
          id="own-beachhero-points"
          className="text-lg font-semibold text-zinc-900"
        >
          Your BeachHero points
        </h2>
        <p className="text-sm text-zinc-500">
          One point per unique verified surfer × beach × capture day. Beach and
          date only — no surfer identities here.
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
        <li>
          <Link className="font-medium underline underline-offset-2" href="/settings/security">
            Account &amp; security
          </Link>
        </li>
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
