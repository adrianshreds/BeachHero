import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "Moderation" };

export default function ModHomePage() {
  return (
    <>
      <PageHeader
        eyebrow="Moderators"
        title="Moderation"
        description="Review session eligibility, abuse reports, and disputed identity claims."
      />
      <ul className="grid gap-4 md:grid-cols-2">
        <li className="border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-zinc-900">
            <Link href="/mod/disputes" className="hover:underline">
              Claim disputes
            </Link>
          </h2>
          <p className="mt-2 text-sm leading-6 text-zinc-600">
            Review contested “That’s me” claims. Participants cannot resolve
            their own disputes.
          </p>
          <Link href="/mod/disputes" className={`${secondaryButtonClass} mt-4 inline-flex`}>
            Open disputes
          </Link>
        </li>
        <li className="border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-zinc-900">
            <Link href="/mod/sessions" className="hover:underline">
              Session eligibility
            </Link>
          </h2>
          <p className="mt-2 text-sm leading-6 text-zinc-600">
            Review self-reported surf sessions. Only moderator-approved eligible
            minutes can contribute to SurfHero.
          </p>
          <Link href="/mod/sessions" className={`${secondaryButtonClass} mt-4 inline-flex`}>
            Open queue
          </Link>
        </li>
        <li className="border border-zinc-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-zinc-900">
            <Link href="/mod/reports" className="hover:underline">
              Reports
            </Link>
          </h2>
          <p className="mt-2 text-sm leading-6 text-zinc-600">
            Triage authenticated abuse reports. Media takedown, appeals, and
            retention policy work continue in the rest of HERO-19.
          </p>
          <Link href="/mod/reports" className={`${secondaryButtonClass} mt-4 inline-flex`}>
            Open reports
          </Link>
        </li>
      </ul>
    </>
  );
}
