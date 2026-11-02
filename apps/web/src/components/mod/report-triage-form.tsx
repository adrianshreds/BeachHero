"use client";

import { useActionState } from "react";
import { primaryButtonClass } from "@/components/ui-links";
import {
  triageModerationReportAction,
  type ReportTriageState,
} from "@/app/actions/moderation-reports";

const initial: ReportTriageState = { ok: false, message: null };

type ReportTriageFormProps = {
  reportId: string;
  currentStatus: string;
};

export function ReportTriageForm({
  reportId,
  currentStatus,
}: ReportTriageFormProps) {
  const [state, formAction, pending] = useActionState(
    triageModerationReportAction,
    initial,
  );

  return (
    <form action={formAction} className="space-y-3 border border-zinc-200 bg-white p-4">
      <input type="hidden" name="report_id" value={reportId} />
      <h3 className="text-sm font-semibold text-zinc-900">Triage status</h3>
      <p className="text-xs leading-5 text-zinc-500">
        Status changes run through an atomic audited RPC. Resolving a report
        does not take down media — that remains a separate moderation action.
      </p>
      <div className="space-y-1">
        <label htmlFor="report-status" className="text-xs font-medium text-zinc-700">
          Status
        </label>
        <select
          id="report-status"
          name="status"
          required
          defaultValue={currentStatus}
          className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm"
        >
          <option value="open">Open</option>
          <option value="in_review">In review</option>
          <option value="resolved">Resolved</option>
          <option value="dismissed">Dismissed</option>
        </select>
      </div>
      <div className="space-y-1">
        <label htmlFor="report-notes" className="text-xs font-medium text-zinc-700">
          Notes (optional)
        </label>
        <textarea
          id="report-notes"
          name="notes"
          rows={3}
          maxLength={2000}
          className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm"
        />
      </div>
      {state.message ? (
        <p
          role={state.ok ? "status" : "alert"}
          className={`text-sm ${state.ok ? "text-emerald-800" : "text-red-800"}`}
        >
          {state.message}
        </p>
      ) : null}
      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Saving…" : "Save triage"}
      </button>
    </form>
  );
}
