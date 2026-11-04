"use client";

import { useActionState } from "react";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import {
  reinstateMediaAction,
  takeDownMediaAction,
  type MediaTakedownState,
} from "@/app/actions/moderation-reports";

const initial: MediaTakedownState = { ok: false, message: null };

type MediaTakedownFormProps = {
  mediaId: string;
  reportId: string;
  isTakenDown: boolean;
  canReinstate: boolean;
};

export function MediaTakedownForm({
  mediaId,
  reportId,
  isTakenDown,
  canReinstate,
}: MediaTakedownFormProps) {
  const [takeDownState, takeDownAction, takeDownPending] = useActionState(
    takeDownMediaAction,
    initial,
  );
  const [reinstateState, reinstateAction, reinstatePending] = useActionState(
    reinstateMediaAction,
    initial,
  );

  const state = isTakenDown ? reinstateState : takeDownState;
  const pending = isTakenDown ? reinstatePending : takeDownPending;

  return (
    <section className="space-y-3 border border-zinc-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-zinc-900">Media takedown</h3>
      <p className="text-xs leading-5 text-zinc-500">
        Provisional policy: takedown blocks gallery and footage delivery
        immediately. Moderators may reinstate within 30 days. After that window,
        Storage bytes are eligible for trusted purge (ops script; not scheduled
        here).
      </p>

      {!isTakenDown ? (
        <form action={takeDownAction} className="space-y-3">
          <input type="hidden" name="media_id" value={mediaId} />
          <input type="hidden" name="report_id" value={reportId} />
          <div className="space-y-1">
            <label htmlFor="takedown-reason" className="text-xs font-medium text-zinc-700">
              Reason
            </label>
            <textarea
              id="takedown-reason"
              name="reason"
              required
              rows={3}
              maxLength={2000}
              className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm"
            />
          </div>
          <button type="submit" className={primaryButtonClass} disabled={pending}>
            {pending ? "Taking down…" : "Take down media"}
          </button>
        </form>
      ) : canReinstate ? (
        <form action={reinstateAction} className="space-y-3">
          <input type="hidden" name="media_id" value={mediaId} />
          <input type="hidden" name="report_id" value={reportId} />
          <div className="space-y-1">
            <label htmlFor="reinstate-notes" className="text-xs font-medium text-zinc-700">
              Notes (optional)
            </label>
            <textarea
              id="reinstate-notes"
              name="notes"
              rows={2}
              maxLength={2000}
              className="w-full border border-zinc-300 bg-white px-3 py-2 text-sm"
            />
          </div>
          <button type="submit" className={secondaryButtonClass} disabled={pending}>
            {pending ? "Reinstating…" : "Reinstate media"}
          </button>
        </form>
      ) : (
        <p className="text-sm text-zinc-600">
          Media is taken down. Reinstate is unavailable (window expired or bytes
          purged).
        </p>
      )}

      {state.message ? (
        <p
          role={state.ok ? "status" : "alert"}
          className={`text-sm ${state.ok ? "text-emerald-800" : "text-red-800"}`}
        >
          {state.message}
        </p>
      ) : null}
    </section>
  );
}
