"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId } from "react";
import { preventOfflineSubmit, useConnectivityHint } from "@/components/offline-notice";
import {
  createSurfSessionAction,
  deleteSurfSessionDraftAction,
  updateSurfSessionAction,
  type SessionActionResult,
} from "@/app/actions/sessions";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";
import { SELF_REPORTED_NOTICE } from "@/lib/sessions/status";

export type SessionBeachOption = {
  id: string;
  name: string;
  timezone: string;
};

type SessionFormProps = {
  beaches: SessionBeachOption[];
  mode: "create" | "edit";
  sessionId?: string;
  status?: string;
  defaults?: {
    beachId?: string;
    localSurfDate?: string;
    startLocal?: string;
    endLocal?: string;
    notes?: string | null;
    footageSearchId?: string;
  };
  editable?: boolean;
};

const initial: SessionActionResult | null = null;

export function SessionForm({
  beaches,
  mode,
  sessionId,
  status = "draft",
  defaults,
  editable = true,
}: SessionFormProps) {
  const router = useRouter();
  const offline = useConnectivityHint() === "offline";
  const offlineReasonId = useId();
  const base = `session-${useId()}`;
  const ids = {
    beach: `${base}-beach`,
    date: `${base}-local-surf-date`,
    start: `${base}-start-local`,
    end: `${base}-end-local`,
    notes: `${base}-notes`,
  };
  const action = mode === "create" ? createSurfSessionAction : updateSurfSessionAction;
  const [state, formAction, pending] = useActionState(action, initial);
  const [deleteState, deleteAction, deletePending] = useActionState(
    deleteSurfSessionDraftAction,
    initial,
  );

  useEffect(() => {
    const redirectTo = state?.redirectTo ?? deleteState?.redirectTo;
    if ((state?.ok || deleteState?.ok) && redirectTo) {
      router.push(redirectTo);
    } else if (state?.ok || deleteState?.ok) {
      router.refresh();
    }
  }, [state, deleteState, router]);

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: beaches.find((b) => b.id === defaults?.beachId)?.timezone
      ?? beaches[0]?.timezone
      ?? "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  const message = deleteState?.message ?? state?.message;
  const ok = deleteState?.message ? deleteState.ok : state?.ok;

  return (
    <div className="space-y-5">
      <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        {SELF_REPORTED_NOTICE}
      </p>

      <p id={offlineReasonId} hidden={!offline} className="text-sm text-amber-950">
        Save, submit and delete are unavailable while your device appears offline.{" "}
        {editable ? "You can keep editing these fields. " : null}
        Check your connection before trying again.
      </p>

      <form action={formAction} aria-busy={pending || undefined} onSubmit={preventOfflineSubmit} aria-describedby={offline ? offlineReasonId : undefined} className="space-y-5">
        {mode === "edit" && sessionId ? (
          <input type="hidden" name="session_id" value={sessionId} />
        ) : null}
        {defaults?.footageSearchId ? (
          <input
            type="hidden"
            name="footage_search_id"
            value={defaults.footageSearchId}
          />
        ) : null}

        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.beach}>
          <span className="font-medium text-zinc-800">Beach</span>
          <select
            id={ids.beach}
            name="beach_id"
            required
            disabled={!editable}
            defaultValue={defaults?.beachId ?? ""}
            className="rounded-md border border-zinc-300 bg-white px-3 py-2 disabled:bg-zinc-100"
          >
            <option value="" disabled>
              Select beach
            </option>
            {beaches.map((beach) => (
              <option key={beach.id} value={beach.id}>
                {beach.name}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.date}>
          <span className="font-medium text-zinc-800">Surf date (beach local)</span>
          <input
            id={ids.date}
            type="date"
            name="local_surf_date"
            required
            disabled={!editable}
            defaultValue={defaults?.localSurfDate ?? today}
            className="rounded-md border border-zinc-300 px-3 py-2 disabled:bg-zinc-100"
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm" htmlFor={ids.start}>
            <span className="font-medium text-zinc-800">Approx start (local)</span>
            <input
              id={ids.start}
              type="time"
              name="start_local"
              required
              disabled={!editable}
              defaultValue={defaults?.startLocal ?? "07:00"}
              className="rounded-md border border-zinc-300 px-3 py-2 disabled:bg-zinc-100"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm" htmlFor={ids.end}>
            <span className="font-medium text-zinc-800">Approx end (local)</span>
            <input
              id={ids.end}
              type="time"
              name="end_local"
              required
              disabled={!editable}
              defaultValue={defaults?.endLocal ?? "09:00"}
              className="rounded-md border border-zinc-300 px-3 py-2 disabled:bg-zinc-100"
            />
          </label>
        </div>
        <p className="text-xs text-zinc-500">
          Times use the beach timezone, including daylight-saving rules. If end
          is earlier than start, it is treated as the next local morning
          (overnight session).
        </p>

        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.notes}>
          <span className="font-medium text-zinc-800">Notes (optional)</span>
          <textarea
            id={ids.notes}
            name="surfer_notes"
            rows={3}
            maxLength={2000}
            disabled={!editable}
            defaultValue={defaults?.notes ?? ""}
            placeholder="Board, conditions, or why you are correcting this draft"
            className="rounded-md border border-zinc-300 px-3 py-2 disabled:bg-zinc-100"
          />
        </label>

        {editable ? (
          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              name="intent"
              value="draft"
              className={secondaryButtonClass}
              disabled={pending || offline}
              aria-describedby={offline ? offlineReasonId : undefined}
            >
              {pending ? "Saving…" : status === "draft" || mode === "create" ? "Save draft" : "Save changes"}
            </button>
            <button
              type="submit"
              name="intent"
              value="submit"
              className={primaryButtonClass}
              disabled={pending || offline}
              aria-describedby={offline ? offlineReasonId : undefined}
            >
              {pending ? "Submitting…" : "Submit for confirmation"}
            </button>
          </div>
        ) : (
          <p className="text-sm text-zinc-600">
            This session is locked after review. Moderators handle eligibility
            corrections.
          </p>
        )}
      </form>

      {mode === "edit" && status === "draft" && sessionId && editable ? (
        <form action={deleteAction} aria-busy={deletePending || undefined} onSubmit={preventOfflineSubmit} aria-describedby={offline ? offlineReasonId : undefined}>
          <input type="hidden" name="session_id" value={sessionId} />
          <button
            type="submit"
            className="text-sm font-medium text-red-700 underline-offset-2 hover:underline"
            disabled={deletePending || offline}
            aria-describedby={offline ? offlineReasonId : undefined}
          >
            {deletePending ? "Deleting…" : "Delete draft"}
          </button>
        </form>
      ) : null}

      {message ? (
        <p
          role={ok ? "status" : "alert"}
          className={`text-sm ${ok ? "text-emerald-800" : "text-red-700"}`}
        >
          {message}
        </p>
      ) : null}
    </div>
  );
}
