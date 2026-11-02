import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { SessionStatusBadge } from "@/components/sessions/session-status-badge";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import {
  ELIGIBILITY_NOTICE,
  presentSessionStatus,
  SELF_REPORTED_NOTICE,
} from "@/lib/sessions/status";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Sessions" };

function formatDuration(minutes: number | null | undefined): string {
  if (minutes == null || Number.isNaN(minutes)) return "—";
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

export default async function SessionsPage() {
  const { userId } = await requireRolesOrRedirect(["surfer", "moderator"], {
    nextPath: "/app/sessions",
  });
  const supabase = await createClient();

  const { data: sessions, error } = await supabase
    .from("surf_sessions")
    .select(
      "id, local_surf_date, start_at, end_at, duration_minutes, status, source, purpose, duration_anomaly, confirmation, eligible_minutes, beaches(name, timezone)",
    )
    .eq("surfer_id", userId)
    .order("local_surf_date", { ascending: false })
    .order("start_at", { ascending: false });

  const { data: discovery } = await supabase
    .from("footage_search_requests")
    .select("id, local_surf_date, status, surf_session_id, beaches(name)")
    .eq("surfer_id", userId)
    .order("local_surf_date", { ascending: false })
    .limit(8);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Sessions"
        description={`${SELF_REPORTED_NOTICE} ${ELIGIBILITY_NOTICE}`}
        actions={
          <Link href="/app/sessions/new" className={primaryButtonClass}>
            Log a session
          </Link>
        }
      />

      {error ? (
        <StatePanel
          variant="error"
          title="Could not load sessions"
          description="Your private sessions are temporarily unavailable. Try again shortly."
        />
      ) : !sessions || sessions.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No SurfHero sessions yet"
          description="Log a self-reported draft when you surfed. Footage-discovery searches stay separate and never auto-award hours."
          action={
            <Link href="/app/sessions/new" className={primaryButtonClass}>
              Log a session
            </Link>
          }
        />
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {sessions.map((session) => {
            const beach = Array.isArray(session.beaches)
              ? session.beaches[0]
              : session.beaches;
            const presentation = presentSessionStatus(session.status);
            return (
              <li key={session.id}>
                <Link
                  href={`/app/sessions/${session.id}`}
                  className="flex flex-col gap-2 px-4 py-4 hover:bg-zinc-50 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-zinc-900">
                      {beach?.name ?? "Beach"} · {session.local_surf_date}
                    </p>
                    <p className="mt-1 text-sm text-zinc-600">
                      {formatDuration(session.duration_minutes)} · {session.source.replace("_", " ")} · SurfHero hours path
                      {session.duration_anomaly ? " · long-session flag" : ""}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      {presentation.description}
                    </p>
                  </div>
                  <SessionStatusBadge status={session.status} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <section aria-labelledby="discovery-heading" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="discovery-heading" className="text-lg font-semibold text-zinc-900">
              Media discovery (separate)
            </h2>
            <p className="mt-1 text-sm text-zinc-600">
              Private find-footage requests are not SurfHero sessions. Link one
              explicitly if you also want to submit those times for ranking
              confirmation.
            </p>
          </div>
          <Link href="/onboarding/find-footage" className={secondaryButtonClass}>
            Find footage
          </Link>
        </div>
        {!discovery || discovery.length === 0 ? (
          <p className="text-sm text-zinc-500">No discovery requests yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {discovery.map((row) => {
              const beach = Array.isArray(row.beaches) ? row.beaches[0] : row.beaches;
              return (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-2 border border-zinc-200 bg-white px-3 py-2"
                >
                  <span>
                    {beach?.name ?? "Beach"} · {row.local_surf_date} · {row.status}
                  </span>
                  {row.surf_session_id ? (
                    <Link
                      href={`/app/sessions/${row.surf_session_id}`}
                      className="font-medium text-zinc-900 underline-offset-2 hover:underline"
                    >
                      Linked SurfHero session
                    </Link>
                  ) : (
                    <Link
                      href={`/app/sessions/new?fromDiscovery=${row.id}`}
                      className="font-medium text-zinc-900 underline-offset-2 hover:underline"
                    >
                      Submit for SurfHero
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
