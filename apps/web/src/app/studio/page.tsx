import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { primaryButtonClass } from "@/components/ui-links";
import { fetchUserRoles } from "@/lib/auth/profile";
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
