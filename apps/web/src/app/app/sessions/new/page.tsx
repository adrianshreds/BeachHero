import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "Log a session" };

const PLANNED_FIELDS = [
  "Beach (from the public directory)",
  "Date and approximate time window",
  "Optional notes",
] as const;

export default function NewSessionPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Log a session"
        description="Manual, self-reported logging. The web app never tracks your location."
      />
      <section aria-labelledby="planned-fields" className="border border-zinc-200 bg-white p-5">
        <h2 id="planned-fields" className="text-lg font-semibold text-zinc-900">
          Planned fields
        </h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-zinc-600">
          {PLANNED_FIELDS.map((field) => (
            <li key={field}>{field}</li>
          ))}
        </ul>
      </section>
      <StatePanel
        variant="empty"
        title="Session logging is not available yet"
        description="The form arrives with the sessions work (HERO-13) and needs sign-in (HERO-6). Nothing is saved from this page."
        action={
          <Link href="/app/sessions" className={secondaryButtonClass}>
            Back to sessions
          </Link>
        }
      />
    </div>
  );
}
