"use client";

import { useActionState } from "react";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import {
  submitMediaReportAction,
  type MediaReportState,
} from "@/app/actions/media-report";

const initial: MediaReportState = { ok: false, message: null };

type MediaReportFormProps = {
  mediaId: string;
  returnTo: string;
};

export function MediaReportForm({ mediaId, returnTo }: MediaReportFormProps) {
  const [state, formAction, pending] = useActionState(
    submitMediaReportAction,
    initial,
  );

  return (
    <form action={formAction} className="space-y-3 border border-zinc-200 bg-white p-4">
      <input type="hidden" name="media_id" value={mediaId} />
      <input type="hidden" name="return_to" value={returnTo} />
      <h3 className="text-sm font-semibold text-zinc-900">Report this media</h3>
      <p className="text-xs leading-5 text-zinc-500">
        Reports go to moderators. Do not include private personal data about
        other people in the details field.
      </p>
      <div className="space-y-1">
        <label htmlFor="report-reason" className="text-xs font-medium text-zinc-700">
          Reason
        </label>
        <select
          id="report-reason"
          name="reason"
          required
          className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900"
          defaultValue=""
        >
          <option value="" disabled>
            Select a reason
          </option>
          <option value="inappropriate">Inappropriate content</option>
          <option value="privacy">Privacy concern</option>
          <option value="copyright">Copyright / ownership</option>
          <option value="spam">Spam or misleading</option>
          <option value="other">Other</option>
        </select>
      </div>
      <div className="space-y-1">
        <label htmlFor="report-details" className="text-xs font-medium text-zinc-700">
          Details (optional)
        </label>
        <textarea
          id="report-details"
          name="details"
          rows={3}
          maxLength={2000}
          className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900"
          placeholder="Short context for moderators"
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
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButtonClass} disabled={pending}>
          {pending ? "Submitting…" : "Submit report"}
        </button>
        <a href={returnTo} className={secondaryButtonClass}>
          Cancel
        </a>
      </div>
    </form>
  );
}
