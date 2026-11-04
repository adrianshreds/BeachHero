import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { SessionConfirmForm } from "@/components/sessions/session-confirm-form";
import { SessionForm } from "@/components/sessions/session-form";
import { SessionStatusBadge } from "@/components/sessions/session-status-badge";
import { BeachesUnavailablePanel } from "@/components/studio/beaches-unavailable";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { formatWallInTimeZone } from "@/lib/auth/beach-time";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { SURFER_SESSION_DETAIL_SELECT } from "@/lib/sessions/selects";
import { listStudioBeaches } from "@/lib/media/beaches";
import {
  canSurferConfirmSession,
  canSurferEditSession,
  ELIGIBILITY_NOTICE,
  eligibleMinutesForDisplay,
  presentSessionConfirmation,
  presentSessionStatus,
  SELF_REPORTED_NOTICE,
} from "@/lib/sessions/status";
import { createClient } from "@/lib/supabase/server";

type SessionDetailProps = {
  params: Promise<{ id: string }>;
};

export async function generateMetadata({
  params,
}: SessionDetailProps): Promise<Metadata> {
  const { id } = await params;
  return { title: `Session ${id.slice(0, 8)}` };
}

export default async function SessionDetailPage({ params }: SessionDetailProps) {
  const { id } = await params;
  const { userId } = await requireRolesOrRedirect(["surfer", "moderator"], {
    nextPath: `/app/sessions/${id}`,
  });
  const supabase = await createClient();
  const beachResult = await listStudioBeaches();

  const { data: session, error } = await supabase
    .from("surf_sessions")
    .select(
      SURFER_SESSION_DETAIL_SELECT,
    )
    .eq("id", id)
    .eq("surfer_id", userId)
    .maybeSingle();

  if (error) {
    return (
      <StatePanel
        variant="error"
        title="Could not load session"
        description="Try again shortly."
        action={
          <Link href="/app/sessions" className={secondaryButtonClass}>
            Back to sessions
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
        description="This session’s beach has no timezone configured, so local times cannot be shown safely."
        action={
          <Link href="/app/sessions" className={secondaryButtonClass}>
            Back to sessions
          </Link>
        }
      />
    );
  }
  const startWall = formatWallInTimeZone(new Date(session.start_at), timezone);
  const endWall = formatWallInTimeZone(new Date(session.end_at), timezone);
  const presentation = presentSessionStatus(session.status);
  const confirmation = presentSessionConfirmation(session.confirmation);
  const editable = canSurferEditSession(session.status);
  const confirmable = canSurferConfirmSession(
    session.status,
    session.confirmation,
  );
  const eligibleMinutes = eligibleMinutesForDisplay(
    session.status,
    session.eligible_minutes,
  );

  const { data: audits } = await supabase
    .from("session_audit_events")
    .select("id, event_type, created_at")
    .eq("surf_session_id", session.id)
    .order("created_at", { ascending: false })
    .limit(12);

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
          <Link href="/app/sessions" className={secondaryButtonClass}>
            All sessions
          </Link>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <SessionStatusBadge status={session.status} />
        <span className="text-sm text-zinc-600">{presentation.description}</span>
      </div>

      <dl className="grid gap-3 border border-zinc-200 bg-white p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-zinc-500">Source</dt>
          <dd className="font-medium text-zinc-900">
            {session.source.replaceAll("_", " ")}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500">Purpose</dt>
          <dd className="font-medium text-zinc-900">
            {session.purpose === "surf_hours"
              ? "SurfHero hours (not media discovery)"
              : session.purpose}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500">Did you surf?</dt>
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
          <dd className="font-medium text-zinc-900">
            {eligibleMinutes}
            {session.status !== "eligible"
              ? " (only after moderator approval)"
              : ""}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500">Local time at the beach</dt>
          <dd className="font-medium text-zinc-900">
            {startWall.replace("T", " ")} → {endWall.replace("T", " ")} ({timezone})
          </dd>
        </div>
      </dl>

      {confirmable ? (
        <SessionConfirmForm
          sessionId={session.id}
          beachId={session.beach_id}
          localSurfDate={session.local_surf_date}
          startLocal={startWall.slice(11)}
          endLocal={endWall.slice(11)}
          notes={session.surfer_notes}
        />
      ) : null}

      {beachResult.ok ? (
        <div className="max-w-xl border border-zinc-200 bg-white p-6">
          <h2 className="text-lg font-semibold text-zinc-900">
            {editable ? "Correct session details" : "Session details"}
          </h2>
          <p className="mt-1 text-sm text-zinc-600">
            Corrections stay private and auditable. Reviewed evidence cannot be
            changed by surfers.
          </p>
          <div className="mt-4">
            <SessionForm
              mode="edit"
              sessionId={session.id}
              status={session.status}
              editable={editable}
              beaches={beachResult.beaches}
              defaults={{
                beachId: session.beach_id,
                localSurfDate: session.local_surf_date,
                startLocal: startWall.slice(11),
                endLocal: endWall.slice(11),
                notes: session.surfer_notes,
              }}
            />
          </div>
        </div>
      ) : (
        <BeachesUnavailablePanel message={beachResult.message} />
      )}

      <section aria-labelledby="audit-heading" className="space-y-3">
        <h2 id="audit-heading" className="text-lg font-semibold text-zinc-900">
          Correction history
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
        <p className="text-xs text-zinc-500">
          Exact private timestamps stay on your account and moderator audit
          tools — they are not shown on public rankings.
        </p>
      </section>
    </div>
  );
}
