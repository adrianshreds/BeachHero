import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { requireRolesOrRedirect } from "@/lib/auth/guards";

export const metadata: Metadata = { title: "Studio settings" };

export default async function StudioSettingsPage() {
  await requireRolesOrRedirect(["photographer", "moderator"], {
    nextPath: "/studio/settings",
  });

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Photographer"
        title="Studio settings"
        description="Photographer preferences will live here as studio tools grow. Account and sign-in controls remain in shared settings."
      />

      <section
        className="border border-zinc-200 bg-white p-5 sm:p-6"
        aria-labelledby="shared-settings-heading"
      >
        <h2
          id="shared-settings-heading"
          className="text-lg font-semibold text-zinc-900"
        >
          Shared account settings
        </h2>
        <p className="mt-2 text-sm leading-6 text-zinc-600">
          Manage your sign-in email, session, and optional password from the
          role-neutral Settings hub.
        </p>
        <Link
          href="/settings"
          className="mt-4 inline-flex rounded-md font-medium text-zinc-900 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-zinc-900"
        >
          Open shared settings
        </Link>
      </section>
    </div>
  );
}
