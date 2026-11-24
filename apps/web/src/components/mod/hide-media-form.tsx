"use client";

import { useId, useState } from "react";
import { useReliableForm } from "@/components/use-reliable-submit";
import { primaryButtonClass } from "@/components/ui-links";
import { hideReportedMediaAction } from "@/app/actions/moderation-reports";

const fieldClass = "w-full border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm";

/** TES-3: moderator hide for one reported media item. */
export function HideMediaForm({ mediaId, reportId }: { mediaId: string; reportId: string | null }) {
  const { state, pending, onSubmit } = useReliableForm(hideReportedMediaAction);
  const [notes, setNotes] = useState("");
  const base = `hide-media-${useId()}`;
  const errorMessage = !pending && !state.ok ? state.message : null;
  const statusMessage = pending ? "Hiding…" : state.ok ? state.message : null;

  return (
    <form
      onSubmit={onSubmit}
      aria-busy={pending}
      aria-describedby={errorMessage ? `${base}-alert` : `${base}-hint`}
      className="space-y-3 border border-zinc-200 bg-white p-4"
    >
      <input type="hidden" name="media_id" value={mediaId} />
      {reportId ? <input type="hidden" name="report_id" value={reportId} /> : null}
      <h3 className="text-sm font-semibold text-zinc-900">Hide this media</h3>
      <p id={`${base}-hint`} className="text-xs leading-5 text-zinc-500">
        Removes it from the public gallery and blocks the uploader from republishing this
        file. Links shared before the hide stop working.{" "}
        {reportId ? "This report is resolved in the same step if it is still open. " : ""}
        The private original is kept. Recorded in the moderation audit.
      </p>
      <div className="space-y-1">
        <label htmlFor={`${base}-notes`} className="text-xs font-medium text-zinc-700">
          Policy violation (required; not shown to uploaders)
        </label>
        <textarea
          id={`${base}-notes`}
          name="notes"
          required
          value={notes}
          onChange={event => setNotes(event.target.value)}
          rows={3}
          maxLength={2000}
          className={fieldClass}
        />
      </div>
      <p role="status" aria-live="polite" className="text-sm text-emerald-800">{statusMessage}</p>
      <p id={`${base}-alert`} role="alert" className="text-sm text-red-800">{errorMessage}</p>
      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Hiding…" : "Hide media"}
      </button>
    </form>
  );
}
