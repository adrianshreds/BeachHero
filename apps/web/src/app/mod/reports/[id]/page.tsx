import Link from "next/link";
import { HideMediaForm } from "@/components/mod/hide-media-form";
import { SecureHiddenMediaForm } from "@/components/mod/secure-hidden-media-form";
import { ReportTriageForm } from "@/components/mod/report-triage-form";
import { StatePanel } from "@/components/state-panel";
import { hiddenMediaStorageState } from "@/lib/media/hidden-media-storage";
import { loadReportDetail } from "@/lib/media/report-queue";

export default async function ModReportDetailPage({params,searchParams}:{
  params:Promise<{id:string}>;searchParams:Promise<{after?:string}>;
}) {
  const {id}=await params, {after}=await searchParams;
  const result=await loadReportDetail(id,typeof after==="string"?after:"");
  if(!result.ok) return <StatePanel variant="error" title="Reports unavailable" description={result.message}/>;
  const media=result.media;
  const hiddenStorage=media?.moderation_status==="removed"?await hiddenMediaStorageState(media.id):null;
  return <div className="space-y-8">
    <Link href="/mod/reports" className="underline">← Report groups</Link>
    <h1 className="text-2xl font-semibold">Reports for this target</h1>
    <p className="break-all text-sm">{result.targetTable} · {result.targetId} · {result.totalReports} reports in this scan</p>
    {media ? <section className="space-y-3" aria-label="Reported media">
      <h2 className="font-semibold">Footage and upload details</h2>
      {result.previewState === "public" ? (media.media_type==="video"
        ? <video src={`/api/media/${media.id}/content`} controls playsInline preload="metadata" aria-label="Reported video" className="max-h-96 w-full"/>
        // Existing public proxy rechecks access on each request.
        // eslint-disable-next-line @next/next/no-img-element
        : <img src={`/api/media/${media.id}/content`} alt="Reported photograph" className="max-h-96 max-w-full object-contain"/>)
        : result.previewState === "check_failed"
          ? <p role="alert">Could not check whether this media is public. Preview withheld. <a href={`/mod/reports/${id}`} className="underline">Refresh this report to retry</a>.</p>
          : <p role="status">Footage preview unavailable: this item is not currently public. Private moderator preview is not implemented here.</p>}
      <p className="text-xs">If the preview fails, refresh to check current availability. No direct Storage link is exposed.</p>
      <dl className="grid gap-3 border p-4 text-sm sm:grid-cols-2">
        {Object.entries({"Uploader ID":media.photographer_id,"Beach ID":media.beach_id,"Drop ID":media.surf_drop_id??"None",
          "Capture date":media.capture_local_date,"Capture time":media.capture_taken_at??"Not recorded","Uploaded at":media.uploaded_at,
          "Type":media.content_type??media.media_type,"Declared bytes":media.declared_byte_size??"Not recorded",
          "Upload status":media.status,"Moderation status":media.moderation_status,"Visibility":media.visibility,
        }).map(([label,value])=><div key={label}><dt className="font-medium">{label}</dt><dd className="break-all">{String(value)}</dd></div>)}
      </dl>
    </section>:<p role="status">Upload details unavailable for this target. <a href={`/mod/reports/${id}`} className="underline">Refresh this report to retry</a>.</p>}
    <section className="space-y-3" aria-label="Related reports">
      <h2 className="font-semibold">Related reports</h2>
      <p className="text-sm">Dismiss reports individually using audited triage. Resolving or dismissing does not remove footage. Reporter identities are omitted; explanations and internal notes stay in this moderator view.</p>
      <Link href={`/mod/reports/${id}`} className="underline">First reports / refresh</Link>
      {result.reports.map(report=><article key={report.id} className="space-y-3 border p-4">
        <h3 className="font-medium">{report.reason} · {report.status}</h3>
        <p className="text-xs">{report.created_at} · Report {report.id}</p>
        <p className="whitespace-pre-wrap text-sm">{report.details?.trim()||"No optional explanation provided."}</p>
        <ReportTriageForm reportId={report.id} currentStatus={report.status}/>
      </article>)}
      {result.nextCursor?<Link className="underline" href={`/mod/reports/${id}?after=${encodeURIComponent(result.nextCursor)}`}>Next reports for this target</Link>:null}
    </section>
    <section className="space-y-3" aria-label="Private triage audit">
      <h2 className="font-semibold">Private triage audit for displayed reports</h2>
      {result.actions===null?<p role="alert">Audit history unavailable. This is not evidence of an empty history.</p>
        :!result.actions.length?<p>No triage actions recorded for these reports.</p>
        :<ul className="space-y-3">{result.actions.map(action=><li key={action.id} className="border p-3 text-sm">
          <p>{action.action_type} · {action.created_at}</p>
          <p className="break-all text-xs">Report {action.target_id} · Moderator {action.moderator_id}</p>
          <p className="whitespace-pre-wrap">{action.notes}</p>
        </li>)}</ul>}
      {result.auditTruncated?<p>Showing the latest 100 audit entries for displayed reports; older entries are not shown.</p>:null}
    </section>
    {media ? <section className="space-y-3" aria-label="Hide media">
      <h2 className="font-semibold">Hide media</h2>
      {media.moderation_status === "removed"
        ? <>
          <p role="status">This media is hidden. It is not in the public gallery and the uploader cannot republish this file.{hiddenStorage==="secured"?" Links shared before the hide no longer work.":""}</p>
          {hiddenStorage==="secured"?null:<SecureHiddenMediaForm mediaId={media.id} storageState={hiddenStorage==="pending"?"pending":"unknown"}/>}
        </>
        // Bound to the report this page is for, never another report on the page.
        : <HideMediaForm mediaId={media.id} reportId={id}/>}
      <p className="text-xs">Report counts and triage status alone do not prove a violation. Hide only for a recorded policy violation. Owner unpublication is not a moderator hide.</p>
    </section> : null}
  </div>;
}
