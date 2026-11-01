import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { primaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "Surfer home" };

const SECTIONS = [
  {
    href: "/app/sessions",
    title: "Sessions",
    body: "Your manually logged, self-reported surf sessions.",
  },
  {
    href: "/app/footage",
    title: "Your Footage",
    body: "Footage that may match you, once matching is enabled.",
  },
  {
    href: "/app/claims",
    title: "Claims",
    body: "Status of “That’s me” claims on footage.",
  },
] as const;

export default function SurferHomePage() {
  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Surfer"
        title="Your SurfHero home"
        description="Log sessions by hand, review footage, and track claims. Nothing on this page is loaded from an account yet."
        actions={
          <Link href="/app/sessions/new" className={primaryButtonClass}>
            Log a session
          </Link>
        }
      />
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
      <p className="text-sm text-zinc-500">
        Explore public pages meanwhile:{" "}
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
