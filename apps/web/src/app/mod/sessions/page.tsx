import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { SessionStatusBadge } from "@/components/sessions/session-status-badge";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import {
  ELIGIBILITY_NOTICE,
  presentSessionConfirmation,
  presentSessionStatus,
  SELF_REPORTED_NOTICE,
} from "@/lib/sessions/status";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Session eligibility reviews" };

function formatDuration(minutes: number | null | undefined): string {
  if (minutes == null || Number.isNaN(minutes)) return "—";
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

export default async function ModSessionsPage() {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/sessions" });
  const supabase = await createClient();

  const { data: queue, error } = await supabase
    .from("surf_sessions")
    .select(
      "id, local_surf_date, duration_minutes, status, confirmation, duration_anomaly, eligible_minutes, source, beaches(name)",
    )
    .in("status", ["submitted", "needs_review", "corrected"])
    .order("local_surf_date", { ascending: false })
    .limit(100);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Moderators"
        title="Session eligibility"
        description={
          <>
            {ELIGIBILITY_NOTICE} {SELF_REPORTED_NOTICE}
          </>
        }
        actions={
          <Link href="/mod" className={secondaryButtonClass}>
            Mod home
          </Link>
        }
      />

      {error ? (
        <StatePanel
          variant="error"
          title="Could not load review queue"
          description="Try again shortly."
        />
      ) : !queue || queue.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No sessions waiting for eligibility"
          description="Submitted and needs-review self-reported sessions appear here."
        />
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {queue.map((session) => {
            const beach = Array.isArray(session.beaches)
              ? session.beaches[0]
              : session.beaches;
            const status = presentSessionStatus(session.status);
            const confirmation = presentSessionConfirmation(session.confirmation);
            return (
              <li key={session.id}>
                <Link
                  href={`/mod/sessions/${session.id}`}
                  className="flex flex-col gap-2 px-4 py-4 hover:bg-zinc-50 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-medium text-zinc-900">
                      {beach?.name ?? "Beach"} · {session.local_surf_date}
                    </p>
                    <p className="mt-1 text-sm text-zinc-600">
                      Reported {formatDuration(session.duration_minutes)}
                      {session.duration_anomaly ? " · anomaly flag" : ""}
                      {" · "}
                      {confirmation.label}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">{status.description}</p>
                  </div>
                  <SessionStatusBadge status={session.status} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
