import type { Metadata } from "next";
import Link from "next/link";
import { MediaTakedownForm } from "@/components/mod/media-takedown-form";
import { ReportTriageForm } from "@/components/mod/report-triage-form";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Report detail" };

type ReportDetailProps = {
  params: Promise<{ id: string }>;
};

export default async function ModReportDetailPage({ params }: ReportDetailProps) {
  const { id } = await params;
  await requireRolesOrRedirect(["moderator"], {
    nextPath: `/mod/reports/${id}`,
  });
  const supabase = await createClient();

  const { data: report, error } = await supabase
    .from("moderation_reports")
    .select(
      "id, reporter_id, target_table, target_id, reason, details, status, created_at, updated_at",
    )
    .eq("id", id)
    .maybeSingle();

  if (error || !report) {
    return (
      <div className="space-y-6">
        <Link href="/mod/reports" className="text-sm text-zinc-600 hover:underline">
          ← Reports
        </Link>
        <StatePanel
          variant="error"
          title="Report not found"
          description="This report is missing or you are not authorized to view it."
        />
      </div>
    );
  }

  const [{ data: reportActions }, { data: mediaActions }] = await Promise.all([
    supabase
      .from("moderation_actions")
      .select("id, action_type, notes, created_at, moderator_id")
      .eq("target_table", "moderation_reports")
      .eq("target_id", report.id)
      .order("created_at", { ascending: false })
      .limit(20),
    report.target_table === "media_assets"
      ? supabase
          .from("moderation_actions")
          .select("id, action_type, notes, created_at, moderator_id")
          .eq("target_table", "media_assets")
          .eq("target_id", report.target_id)
          .order("created_at", { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [] as Array<{
          id: string;
          action_type: string;
          notes: string | null;
          created_at: string;
          moderator_id: string;
        }> }),
  ]);

  const actions = [...(reportActions ?? []), ...(mediaActions ?? [])]
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    )
    .slice(0, 20);

  let mediaTakenDown = false;
  let canReinstate = false;
  if (report.target_table === "media_assets") {
    const { data: media } = await supabase
      .from("media_assets")
      .select("id, moderation_status")
      .eq("id", report.target_id)
      .maybeSingle();
    mediaTakenDown = media?.moderation_status === "removed";

    // Window enforcement is authoritative in begin_media_reinstatement RPC.
    // UI only needs an active (unpurged, unreinstated) event row.
    const { data: takedown } = await supabase
      .from("media_takedown_events")
      .select("id")
      .eq("media_asset_id", report.target_id)
      .is("reinstated_at", null)
      .is("purged_at", null)
      .order("taken_down_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    canReinstate = Boolean(mediaTakenDown && takedown);
  }

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <Link href="/mod/reports" className="text-sm text-zinc-600 hover:underline">
          ← Reports
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          {report.reason}
        </h1>
        <p className="text-sm text-zinc-600">
          Status <span className="font-medium">{report.status}</span>
          <span aria-hidden className="mx-2">
            ·
          </span>
          {report.target_table} / {report.target_id}
        </p>
      </div>

      <dl className="grid gap-3 border border-zinc-200 bg-white p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Reporter
          </dt>
          <dd className="mt-1 font-mono text-xs text-zinc-800">
            {report.reporter_id ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Created
          </dt>
          <dd className="mt-1 text-zinc-800">
            {new Date(report.created_at).toLocaleString()}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Details
          </dt>
          <dd className="mt-1 whitespace-pre-wrap text-zinc-700">
            {report.details?.trim() || "No additional details."}
          </dd>
        </div>
      </dl>

      <ReportTriageForm reportId={report.id} currentStatus={report.status} />

      {report.target_table === "media_assets" ? (
        <MediaTakedownForm
          mediaId={report.target_id}
          reportId={report.id}
          isTakenDown={mediaTakenDown}
          canReinstate={canReinstate}
        />
      ) : null}

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-zinc-900">Audit actions</h2>
        {!actions || actions.length === 0 ? (
          <p className="text-sm text-zinc-500">No triage actions recorded yet.</p>
        ) : (
          <ul className="space-y-2 border border-zinc-200 bg-white">
            {actions.map((action) => (
              <li key={action.id} className="border-b border-zinc-100 px-4 py-3 last:border-0">
                <p className="text-sm font-medium text-zinc-900">
                  {action.action_type}
                </p>
                <p className="text-xs text-zinc-500">
                  {new Date(action.created_at).toLocaleString()}
                </p>
                {action.notes ? (
                  <p className="mt-1 text-sm text-zinc-600">{action.notes}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Link href="/mod/sessions" className={secondaryButtonClass}>
        Session eligibility queue
      </Link>
    </div>
  );
}
