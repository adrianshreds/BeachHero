import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { SessionForm } from "@/components/sessions/session-form";
import { BeachesUnavailablePanel } from "@/components/studio/beaches-unavailable";
import { secondaryButtonClass } from "@/components/ui-links";
import {
  formatWallInTimeZone,
} from "@/lib/auth/beach-time";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { listStudioBeaches } from "@/lib/media/beaches";
import { SELF_REPORTED_NOTICE } from "@/lib/sessions/status";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Log a session" };

type NewSessionPageProps = {
  searchParams: Promise<{ fromDiscovery?: string }>;
};

export default async function NewSessionPage({ searchParams }: NewSessionPageProps) {
  await requireRolesOrRedirect(["surfer", "moderator"], {
    nextPath: "/app/sessions/new",
  });
  const params = await searchParams;
  const beachResult = await listStudioBeaches();

  let defaults:
    | {
        beachId?: string;
        localSurfDate?: string;
        startLocal?: string;
        endLocal?: string;
        footageSearchId?: string;
        notes?: string | null;
      }
    | undefined;

  if (params.fromDiscovery && beachResult.ok) {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user) {
      const { data: discovery } = await supabase
        .from("footage_search_requests")
        .select(
          "id, beach_id, local_surf_date, approx_start_at, approx_end_at, surf_session_id, beaches(timezone)",
        )
        .eq("id", params.fromDiscovery)
        .eq("surfer_id", user.id)
        .maybeSingle();

      if (discovery && !discovery.surf_session_id) {
        const beach = Array.isArray(discovery.beaches)
          ? discovery.beaches[0]
          : discovery.beaches;
        const tz = beach?.timezone;
        if (!tz) {
          defaults = {
            beachId: discovery.beach_id,
            localSurfDate: discovery.local_surf_date,
            footageSearchId: discovery.id,
            notes:
              "Prefill from private footage-discovery request. Submitting creates a separate SurfHero hours session.",
          };
        } else {
          defaults = {
            beachId: discovery.beach_id,
            localSurfDate: discovery.local_surf_date,
            startLocal: formatWallInTimeZone(
              new Date(discovery.approx_start_at),
              tz,
            ).slice(11),
            endLocal: formatWallInTimeZone(
              new Date(discovery.approx_end_at),
              tz,
            ).slice(11),
            footageSearchId: discovery.id,
            notes:
              "Prefill from private footage-discovery request. Submitting creates a separate SurfHero hours session.",
          };
        }
      }
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Log a session"
        description={SELF_REPORTED_NOTICE}
        actions={
          <Link href="/app/sessions" className={secondaryButtonClass}>
            All sessions
          </Link>
        }
      />
      <p className="max-w-2xl text-sm leading-6 text-zinc-600">
        This form is the SurfHero hours path (<code className="text-xs">purpose=surf_hours</code>).
        Media discovery uses a separate private search request and never
        auto-awards ranking hours.
      </p>
      {beachResult.ok ? (
        <div className="max-w-xl border border-zinc-200 bg-white p-6">
          <SessionForm
            mode="create"
            beaches={beachResult.beaches}
            defaults={defaults}
          />
        </div>
      ) : (
        <BeachesUnavailablePanel message={beachResult.message} />
      )}
    </div>
  );
}
