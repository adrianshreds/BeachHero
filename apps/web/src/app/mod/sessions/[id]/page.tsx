import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { ModSessionReviewForm } from "@/components/sessions/mod-session-review-form";
import { SessionStatusBadge } from "@/components/sessions/session-status-badge";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { formatWallInTimeZone } from "@/lib/auth/beach-time";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { MOD_SESSION_DETAIL_SELECT } from "@/lib/sessions/selects";
import {
  ELIGIBILITY_NOTICE,
  eligibleMinutesForDisplay,
  presentSessionConfirmation,
  presentSessionStatus,
  SELF_REPORTED_NOTICE,
} from "@/lib/sessions/status";
import { createClient } from "@/lib/supabase/server";

type ModSessionDetailProps = {
  params: Promise<{ id: string }>;
};

export async function generateMetadata({
  params,
}: ModSessionDetailProps): Promise<Metadata> {
  const { id } = await params;
  return { title: `Review session ${id.slice(0, 8)}` };
}

export default async function ModSessionDetailPage({
  params,
}: ModSessionDetailProps) {
  const { id } = await params;
  await requireRolesOrRedirect(["moderator"], {
    nextPath: `/mod/sessions/${id}`,
  });
  const supabase = await createClient();

  const { data: session, error } = await supabase
    .from("surf_sessions")
    .select(
      MOD_SESSION_DETAIL_SELECT,
    )
    .eq("id", id)
    .maybeSingle();

  if (error) {
    return (
      <StatePanel
        variant="error"
        title="Could not load session"
        description="Try again shortly."
        action={
          <Link href="/mod/sessions" className={secondaryButtonClass}>
            Back to queue
          </Link>
        }
      />
    );
  }
  if (!session) {
    notFound();
  }

  const beach = Array.isArray(session.beaches)
    ? session.beaches[0]
    : session.beaches;
  const timezone = beach?.timezone;
  if (!timezone) {
    return (
      <StatePanel
        variant="error"
        title="Beach timezone missing"
        description="This session’s beach has no timezone configured, so local times cannot be reviewed safely."
        action={
          <Link href="/mod/sessions" className={secondaryButtonClass}>
            Back to queue
          </Link>
        }
      />
    );
  }
  const startWall = formatWallInTimeZone(new Date(session.start_at), timezone);
  const endWall = formatWallInTimeZone(new Date(session.end_at), timezone);
  const status = presentSessionStatus(session.status);
  const confirmation = presentSessionConfirmation(session.confirmation);
  const eligibleMinutes = eligibleMinutesForDisplay(
    session.status,
    session.eligible_minutes,
  );

  const { data: audits } = await supabase
    .from("session_audit_events")
    .select("id, event_type, created_at")
    .eq("surf_session_id", session.id)
    .order("created_at", { ascending: false })
    .limit(20);

  return (
    <div className="space-y-8">
      <PageHeader
        title={beach?.name ?? "Surf session"}
        description={
          <>
            {SELF_REPORTED_NOTICE} {ELIGIBILITY_NOTICE}
          </>
        }
        actions={
          <Link href="/mod/sessions" className={secondaryButtonClass}>
            All reviews
          </Link>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <SessionStatusBadge status={session.status} />
        <span className="text-sm text-zinc-600">{status.description}</span>
      </div>

      <dl className="grid gap-3 border border-zinc-200 bg-white p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-zinc-500">Confirmation</dt>
          <dd className="font-medium text-zinc-900">{confirmation.label}</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Reported duration</dt>
          <dd className="font-medium text-zinc-900">
            {session.duration_minutes ?? 0} minutes
            {session.duration_anomaly ? " (anomaly flagged)" : ""}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500">Eligible minutes</dt>
          <dd className="font-medium text-zinc-900">{eligibleMinutes}</dd>
        </div>
        <div>
          <dt className="text-zinc-500">Local time at the beach</dt>
          <dd className="font-medium text-zinc-900">
            {startWall.replace("T", " ")} → {endWall.replace("T", " ")} ({timezone})
          </dd>
        </div>
        {session.surfer_notes ? (
          <div className="sm:col-span-2">
            <dt className="text-zinc-500">Surfer notes</dt>
            <dd className="font-medium text-zinc-900">{session.surfer_notes}</dd>
          </div>
        ) : null}
        {session.review_notes ? (
          <div className="sm:col-span-2">
            <dt className="text-zinc-500">Review notes</dt>
            <dd className="font-medium text-zinc-900">{session.review_notes}</dd>
          </div>
        ) : null}
      </dl>

      <ModSessionReviewForm
        sessionId={session.id}
        localSurfDate={session.local_surf_date}
        beachTimezone={timezone}
        startLocal={startWall.slice(11)}
        endLocal={endWall.slice(11)}
        durationAnomaly={Boolean(session.duration_anomaly)}
        confirmation={session.confirmation}
      />

      <section aria-labelledby="audit-heading" className="space-y-3">
        <h2 id="audit-heading" className="text-lg font-semibold text-zinc-900">
          Audit history
        </h2>
        {!audits || audits.length === 0 ? (
          <p className="text-sm text-zinc-500">No audit events yet.</p>
        ) : (
          <ul className="space-y-2 text-sm text-zinc-700">
            {audits.map((event) => (
              <li key={event.id} className="border border-zinc-200 bg-white px-3 py-2">
                <span className="font-medium">{event.event_type}</span>
                <span className="text-zinc-500">
                  {" "}
                  · {new Date(event.created_at).toISOString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
