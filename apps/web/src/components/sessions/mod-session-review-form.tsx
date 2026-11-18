"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId } from "react";
import { preventOfflineSubmit, useConnectivityHint } from "@/components/offline-notice";
import {
  reviewSurfSessionEligibilityAction,
  type ModSessionActionResult,
} from "@/app/actions/moderation-sessions";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { ELIGIBILITY_NOTICE } from "@/lib/sessions/status";

type ModSessionReviewFormProps = {
  sessionId: string;
  localSurfDate: string;
  beachTimezone: string;
  startLocal: string;
  endLocal: string;
  durationAnomaly: boolean;
  confirmation: string;
};

const initial: ModSessionActionResult | null = null;

export function ModSessionReviewForm({
  sessionId,
  localSurfDate,
  beachTimezone,
  startLocal,
  endLocal,
  durationAnomaly,
  confirmation,
}: ModSessionReviewFormProps) {
  const router = useRouter();
  const offline = useConnectivityHint() === "offline";
  const offlineReasonId = useId();
  const base = `mod-session-review-${useId()}`;
  const ids = {
    start: `${base}-start-local`,
    end: `${base}-end-local`,
    notes: `${base}-review-notes`,
  };
  const [state, formAction, pending] = useActionState(
    reviewSurfSessionEligibilityAction,
    initial,
  );

  useEffect(() => {
    if (state?.ok && state.redirectTo) {
      router.push(state.redirectTo);
    } else if (state?.ok) {
      router.refresh();
    }
  }, [state, router]);

  const canApprove = confirmation === "yes";

  return (
    <div className="space-y-4 border border-zinc-200 bg-white p-6">
      <div>
        <h2 className="text-lg font-semibold text-zinc-900">Eligibility review</h2>
        <p className="mt-1 text-sm text-zinc-600">{ELIGIBILITY_NOTICE}</p>
        {durationAnomaly ? (
          <p className="mt-2 text-sm text-amber-900">
            Duration anomaly flagged (&gt; 18 hours). Add notes before approving.
          </p>
        ) : null}
        {!canApprove ? (
          <p className="mt-2 text-sm text-red-800">
            Surfer has not confirmed Yes — eligible approval is blocked in the
            database.
          </p>
        ) : null}
      </div>

      <p id={offlineReasonId} hidden={!offline} className="text-sm text-amber-950">
        Your device appears offline. Check your connection before submitting.
      </p>
      <form action={formAction} aria-busy={pending || undefined} onSubmit={preventOfflineSubmit} aria-describedby={offline ? offlineReasonId : undefined} className="space-y-4">
        <input type="hidden" name="session_id" value={sessionId} />
        <input type="hidden" name="local_surf_date" value={localSurfDate} />
        <input type="hidden" name="beach_timezone" value={beachTimezone} />

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm" htmlFor={ids.start}>
            <span className="font-medium text-zinc-800">
              Corrected start (optional)
            </span>
            <input
              id={ids.start}
              type="time"
              name="start_local"
              defaultValue={startLocal}
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm" htmlFor={ids.end}>
            <span className="font-medium text-zinc-800">
              Corrected end (optional)
            </span>
            <input
              id={ids.end}
              type="time"
              name="end_local"
              defaultValue={endLocal}
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.notes}>
          <span className="font-medium text-zinc-800">Review notes</span>
          <textarea
            id={ids.notes}
            name="review_notes"
            rows={3}
            maxLength={2000}
            className="rounded-md border border-zinc-300 px-3 py-2"
            placeholder="Required for unusually long approvals"
          />
        </label>

        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            name="decision"
            value="eligible"
            className={primaryButtonClass}
            disabled={pending || !canApprove || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            {pending ? "Saving…" : "Mark eligible"}
          </button>
          <button
            type="submit"
            name="decision"
            value="rejected"
            className={secondaryButtonClass}
            disabled={pending || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            Reject
          </button>
          <button
            type="submit"
            name="decision"
            value="corrected"
            className={secondaryButtonClass}
            disabled={pending || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            Apply time correction
          </button>
          <button
            type="submit"
            name="decision"
            value="needs_review"
            className={secondaryButtonClass}
            disabled={pending || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            Keep in review
          </button>
        </div>
      </form>

      {state?.message ? (
        <p
          role={state.ok ? "status" : "alert"}
          className={`text-sm ${state.ok ? "text-emerald-800" : "text-red-700"}`}
        >
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
