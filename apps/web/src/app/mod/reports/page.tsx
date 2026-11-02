import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";
import { requireRolesOrRedirect } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Moderation reports" };

export default async function ModReportsPage() {
  await requireRolesOrRedirect(["moderator"], { nextPath: "/mod/reports" });
  const supabase = await createClient();

  const { data: reports, error } = await supabase
    .from("moderation_reports")
    .select("id, target_table, target_id, reason, status, created_at, reporter_id")
    .order("created_at", { ascending: false })
    .limit(100);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Moderators"
        title="Reports"
        description="Authenticated abuse reports. Server RLS limits reads to reporters and moderators; only moderators can triage."
        actions={
          <Link href="/mod" className={secondaryButtonClass}>
            Mod home
          </Link>
        }
      />

      {error ? (
        <StatePanel
          variant="error"
          title="Reports unavailable"
          description="The moderation report queue could not be loaded."
        />
      ) : !reports || reports.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No reports yet"
          description="When users submit reports against visible content, open items appear here for triage."
        />
      ) : (
        <ul className="divide-y divide-zinc-200 border border-zinc-200 bg-white">
          {reports.map((report) => (
            <li key={report.id}>
              <Link
                href={`/mod/reports/${report.id}`}
                className="flex flex-col gap-1 px-4 py-3 hover:bg-zinc-50 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="text-sm font-medium text-zinc-900">
                    {report.reason}
                  </p>
                  <p className="text-xs text-zinc-500">
                    {report.target_table} · {report.target_id}
                  </p>
                </div>
                <div className="text-xs text-zinc-600">
                  <span className="font-medium uppercase tracking-wide">
                    {report.status}
                  </span>
                  <span aria-hidden className="mx-2">
                    ·
                  </span>
                  {new Date(report.created_at).toLocaleString()}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
