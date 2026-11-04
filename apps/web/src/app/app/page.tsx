import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { fetchUserRoles } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Surfer home" };

const SECTIONS = [
  {
    href: "/app/footage",
    title: "Your Footage",
    body: "Private shots photographers have shared with you.",
  },
  {
    href: "/app/claims",
    title: "Claims",
    body: "“That’s me” requests — needs photographer verification.",
  },
  {
    href: "/app/sessions",
    title: "Sessions",
    body: "Self-reported surf sessions for SurfHero hours.",
  },
] as const;

type AppHomeProps = {
  searchParams: Promise<{ findFootage?: string }>;
};

export default async function SurferHomePage({ searchParams }: AppHomeProps) {
  const params = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const roles = user ? await fetchUserRoles(supabase, user.id) : [];

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Surfer"
        title="Your SurfHero home"
        description="Find shots from your last surf, review shared footage, and log sessions."
        actions={
          <>
            <Link href="/onboarding/find-footage" className={primaryButtonClass}>
              Find my footage
            </Link>
            <Link href="/app/sessions/new" className={secondaryButtonClass}>
              Log a session
            </Link>
          </>
        }
      />
      {params.findFootage === "submitted" ? (
        <p
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          Footage search submitted. Check Your Footage when a photographer
          shares something with you.
        </p>
      ) : null}
      <ul className="grid gap-4 md:grid-cols-3">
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
        {roles.includes("photographer") ? (
          <li>
            <Link className="font-medium underline underline-offset-2" href="/studio">
              Switch to photographer studio
            </Link>
          </li>
        ) : null}
      </ul>
      <p className="text-sm text-zinc-500">
        Explore{" "}
        <Link href="/beaches" className="underline underline-offset-2">
          beaches
        </Link>{" "}
        ·{" "}
        <Link href="/rankings/surfhero" className="underline underline-offset-2">
          SurfHero rankings
        </Link>
      </p>
    </div>
  );
}
