"use client";

import { useId, useState } from "react";
import { useReliableForm } from "@/components/use-reliable-submit";
import { primaryButtonClass } from "@/components/ui-links";
import {
  triageModerationReportAction,
} from "@/app/actions/moderation-reports";

type ReportTriageFormProps = {
  reportId: string;
  currentStatus: string;
};

const fieldClass = "w-full border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm";

export function ReportTriageForm({
  reportId,
  currentStatus,
}: ReportTriageFormProps) {
  const { state, pending, onSubmit } = useReliableForm(triageModerationReportAction);
  const [status, setStatus] = useState(currentStatus);
  const [notes, setNotes] = useState("");

  // Per-instance ids: unique even if the same report renders this form twice,
  // stable across re-renders. reportId is used only as the submitted value.
  const base = `report-triage-${useId()}`;
  const ids = {
    hint: `${base}-hint`,
    status: `${base}-status`,
    notes: `${base}-notes`,
    live: `${base}-live`,
    alert: `${base}-alert`,
  };
  const errorMessage = !pending && !state.ok ? state.message : null;
  const statusMessage = pending ? "Saving triage…" : state.ok ? state.message : null;

  return (
    <form
      onSubmit={onSubmit}
      aria-busy={pending}
      aria-describedby={errorMessage ? ids.alert : undefined}
      className="space-y-3 border border-zinc-200 bg-white p-4"
    >
      <input type="hidden" name="report_id" value={reportId} />
      <h3 className="text-sm font-semibold text-zinc-900">Triage status</h3>
      <p id={ids.hint} className="text-xs leading-5 text-zinc-500">
        Status changes run through an atomic audited RPC. Resolving a report
        does not take down media — that remains a separate moderation action.
      </p>
      <div className="space-y-1">
        <label htmlFor={ids.status} className="text-xs font-medium text-zinc-700">
          Status (required)
        </label>
        <select
          id={ids.status}
          name="status"
          required
          aria-describedby={ids.hint}
          value={status}
          onChange={event => setStatus(event.target.value)}
          className={fieldClass}
        >
          <option value="open">Open</option>
          <option value="in_review">In review</option>
          <option value="resolved">Resolved</option>
          <option value="dismissed">Dismissed</option>
        </select>
      </div>
      <div className="space-y-1">
        <label htmlFor={ids.notes} className="text-xs font-medium text-zinc-700">
          Internal moderator notes (optional; not shown to uploaders)
        </label>
        <textarea
          id={ids.notes}
          name="notes"
          value={notes}
          onChange={event => setNotes(event.target.value)}
          rows={3}
          maxLength={2000}
          className={fieldClass}
        />
      </div>
      {/* Live regions stay mounted so screen readers announce later updates. */}
      <p id={ids.live} role="status" aria-live="polite" className="text-sm text-emerald-800">
        {statusMessage}
      </p>
      <p id={ids.alert} role="alert" className="text-sm text-red-800">
        {errorMessage}
      </p>
      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Saving…" : "Save triage"}
      </button>
    </form>
  );
}
