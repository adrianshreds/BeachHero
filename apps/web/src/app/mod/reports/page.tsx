import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { loadReportQueue } from "@/lib/media/report-queue";

export const metadata: Metadata = { title: "Reports" };

export default async function ModReportsPage({searchParams}:{searchParams:Promise<{after?:string}>}) {
  const {after} = await searchParams;
  const result = await loadReportQueue(typeof after==="string"?after:"");
  return <div className="space-y-8">
    <PageHeader title="Reports by media" description="One queue item per reported target. Report counts never trigger automatic removal." />
    <p className="text-sm">Counts reflect this scan, not a locked snapshot. Refresh after new reports or triage.</p>
    <Link href="/mod/reports" className="text-sm underline">Refresh from first page</Link>
    {!result.ok ? <StatePanel variant="error" title="Reports unavailable" description={result.message} />
      : !result.groups.length ? <StatePanel variant="empty" title="No report groups on this page" />
      : <ul className="divide-y border bg-white">{result.groups.map(group=><li key={group.key}>
        <Link href={`/mod/reports/${group.reportId}`} className="block space-y-1 p-4 hover:bg-zinc-50">
          <p className="break-all text-sm font-medium">{group.targetTable} · {group.targetId}</p>
          <p className="text-sm">{group.count} reports · {group.activeCount} open / in review</p>
          <p className="text-xs">{group.reasons.join(" · ")}</p>
        </Link>
      </li>)}</ul>}
    {result.ok && result.nextCursor ? <Link className="underline" href={`/mod/reports?after=${encodeURIComponent(result.nextCursor)}`}>Next media groups</Link>:null}
    <p><Link href="/mod" className="underline">Mod home</Link></p>
  </div>;
}
