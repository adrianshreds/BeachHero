"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { useReliableForm } from "@/components/use-reliable-submit";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import {
  submitMediaReportAction,
} from "@/app/actions/media-report";

type MediaReportFormProps = {
  mediaId: string;
  returnTo: string;
};

const REASON_REQUIRED_MESSAGE = "Choose a reason before submitting.";
const fieldClass = "w-full border border-zinc-300 bg-white px-3 py-2 text-base text-zinc-900 sm:text-sm";

export function MediaReportForm({ mediaId, returnTo }: MediaReportFormProps) {
  const { state, pending, onSubmit } = useReliableForm(submitMediaReportAction);
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const reasonRef = useRef<HTMLSelectElement>(null);

  // Per-instance ids: unique even if the same media renders this form twice,
  // stable across re-renders. mediaId is used only as the submitted value.
  const base = `media-report-${useId()}`;
  const ids = {
    hint: `${base}-hint`,
    reason: `${base}-reason`,
    reasonError: `${base}-reason-error`,
    details: `${base}-details`,
    status: `${base}-status`,
    alert: `${base}-alert`,
  };
  // A confirmed report is final for this form: the database has no duplicate guard.
  const submitted = state.ok;
  const errorMessage = !pending && !state.ok ? state.message : null;
  const statusMessage = pending ? "Submitting report…" : state.ok ? state.message : null;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (submitted) {
      event.preventDefault();
      return;
    }
    if (!String(new FormData(event.currentTarget).get("reason") ?? "").trim()) {
      // Checked before the shared submission lock is taken, so nothing is held.
      event.preventDefault();
      setReasonError(REASON_REQUIRED_MESSAGE);
      reasonRef.current?.focus();
      return;
    }
    setReasonError(null);
    return onSubmit(event);
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      aria-busy={pending}
      aria-describedby={errorMessage ? ids.alert : undefined}
      className="space-y-3 border border-zinc-200 bg-white p-4"
    >
      <input type="hidden" name="media_id" value={mediaId} />
      <input type="hidden" name="return_to" value={returnTo} />
      <h3 className="text-sm font-semibold text-zinc-900">Report this media</h3>
      <p id={ids.hint} className="text-xs leading-5 text-zinc-500">
        Reports go to moderators and do not automatically remove media. Do not include private personal data about
        other people in the details field.
      </p>
      <div className="space-y-1">
        <label htmlFor={ids.reason} className="text-xs font-medium text-zinc-700">
          Reason (required)
        </label>
        <select
          ref={reasonRef}
          id={ids.reason}
          name="reason"
          required
          aria-invalid={reasonError ? true : undefined}
          aria-describedby={reasonError ? ids.reasonError : undefined}
          className={fieldClass}
          value={reason}
          onChange={event => {
            setReason(event.target.value);
            if (event.target.value) setReasonError(null);
          }}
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
        {reasonError ? (
          <p id={ids.reasonError} className="text-sm text-red-800">
            {reasonError}
          </p>
        ) : null}
      </div>
      <div className="space-y-1">
        <label htmlFor={ids.details} className="text-xs font-medium text-zinc-700">
          Details (optional)
        </label>
        <textarea
          id={ids.details}
          name="details"
          value={details}
          onChange={event => setDetails(event.target.value)}
          aria-describedby={ids.hint}
          rows={3}
          maxLength={2000}
          className={fieldClass}
          placeholder="Short context for moderators"
        />
      </div>
      {/* Live regions stay mounted so screen readers announce later updates. */}
      <p id={ids.status} role="status" aria-live="polite" className="text-sm text-emerald-800">
        {statusMessage}
      </p>
      <p id={ids.alert} role="alert" className="text-sm text-red-800">
        {errorMessage}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButtonClass} disabled={pending || submitted}>
          {pending ? "Submitting…" : submitted ? "Report submitted" : "Submit report"}
        </button>
        <a href={returnTo} className={secondaryButtonClass}>
          Cancel
        </a>
      </div>
    </form>
  );
}
