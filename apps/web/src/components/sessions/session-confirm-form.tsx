"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId } from "react";
import { preventOfflineSubmit, useConnectivityHint } from "@/components/offline-notice";
import {
  confirmSurfSessionAction,
  type SessionActionResult,
} from "@/app/actions/sessions";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import {
  ELIGIBILITY_NOTICE,
  SELF_REPORTED_NOTICE,
} from "@/lib/sessions/status";

type SessionConfirmFormProps = {
  sessionId: string;
  beachId: string;
  localSurfDate: string;
  startLocal: string;
  endLocal: string;
  notes?: string | null;
};

const initial: SessionActionResult | null = null;

export function SessionConfirmForm({
  sessionId,
  beachId,
  localSurfDate,
  startLocal,
  endLocal,
  notes,
}: SessionConfirmFormProps) {
  const router = useRouter();
  const offline = useConnectivityHint() === "offline";
  const offlineReasonId = useId();
  const base = `session-confirm-${useId()}`;
  const ids = {
    start: `${base}-start-local`,
    end: `${base}-end-local`,
    notes: `${base}-notes`,
  };
  const [state, formAction, pending] = useActionState(
    confirmSurfSessionAction,
    initial,
  );

  useEffect(() => {
    if (state?.ok && state.redirectTo) {
      router.push(state.redirectTo);
    } else if (state?.ok) {
      router.refresh();
    }
  }, [state, router]);

  return (
    <div className="space-y-4 border border-zinc-200 bg-white p-6">
      <div>
        <h2 className="text-lg font-semibold text-zinc-900">Did you surf?</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Presence at the beach is not surfing. Confirm yes only if you actually
          surfed, adjust the real water time, or skip for later.
        </p>
        <p className="mt-2 text-sm text-amber-950">{SELF_REPORTED_NOTICE}</p>
        <p className="mt-1 text-sm text-zinc-600">{ELIGIBILITY_NOTICE}</p>
      </div>

      <p id={offlineReasonId} hidden={!offline} className="text-sm text-amber-950">
        Your device appears offline. Check your connection before submitting.
      </p>
      <form action={formAction} aria-busy={pending || undefined} onSubmit={preventOfflineSubmit} aria-describedby={offline ? offlineReasonId : undefined} className="space-y-4">
        <input type="hidden" name="session_id" value={sessionId} />
        <input type="hidden" name="beach_id" value={beachId} />
        <input type="hidden" name="local_surf_date" value={localSurfDate} />

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm" htmlFor={ids.start}>
            <span className="font-medium text-zinc-800">Actual start (local)</span>
            <input
              id={ids.start}
              type="time"
              name="start_local"
              required
              defaultValue={startLocal}
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm" htmlFor={ids.end}>
            <span className="font-medium text-zinc-800">Actual end (local)</span>
            <input
              id={ids.end}
              type="time"
              name="end_local"
              required
              defaultValue={endLocal}
              className="rounded-md border border-zinc-300 px-3 py-2"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.notes}>
          <span className="font-medium text-zinc-800">Notes (optional)</span>
          <textarea
            id={ids.notes}
            name="surfer_notes"
            rows={2}
            maxLength={2000}
            defaultValue={notes ?? ""}
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>

        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            name="response"
            value="yes"
            className={primaryButtonClass}
            disabled={pending || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            {pending ? "Saving…" : "Yes, I surfed"}
          </button>
          <button
            type="submit"
            name="response"
            value="no"
            className={secondaryButtonClass}
            disabled={pending || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            No, I did not surf
          </button>
          <button
            type="submit"
            name="response"
            value="skipped"
            className={secondaryButtonClass}
            disabled={pending || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            Skip for now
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
