"use client";

import { useActionState, useEffect, useId } from "react";
import { useRouter } from "next/navigation";
import {
  updateSurfDropAction,
  type StudioActionResult,
} from "@/app/actions/studio";
import { primaryButtonClass } from "@/components/ui-links";
import { formatWallInTimeZone } from "@/lib/auth/beach-time";

type EditDropFormProps = {
  dropId: string;
  title: string;
  captureLocalDate: string;
  captureStartAt: string;
  captureEndAt: string;
  defaultVisibility: string;
  timeZone: string;
  captureLocked?: boolean;
};

const initial: StudioActionResult | null = null;

export function EditDropForm({
  dropId,
  title,
  captureLocalDate,
  captureStartAt,
  captureEndAt,
  defaultVisibility,
  timeZone,
  captureLocked = false,
}: EditDropFormProps) {
  const router = useRouter();
  const [state, action, pending] = useActionState(updateSurfDropAction, initial);
  const base = `edit-drop-${useId()}`;
  const errorId = `${base}-error`;
  const failed = state?.ok === false;
  const ids = {
    title: `${base}-title`,
    date: `${base}-capture-local-date`,
    start: `${base}-capture-start-local`,
    end: `${base}-capture-end-local`,
    private: `${base}-visibility-private`,
    public: `${base}-visibility-public`,
  };

  useEffect(() => {
    if (state?.ok) {
      router.refresh();
    }
  }, [state, router]);

  const startLocal = formatWallInTimeZone(new Date(captureStartAt), timeZone).slice(
    11,
  );
  const endLocal = formatWallInTimeZone(new Date(captureEndAt), timeZone).slice(11);

  return (
    <form action={action} aria-busy={pending || undefined} className="space-y-4">
      <input type="hidden" name="drop_id" value={dropId} />
      <label className="flex flex-col gap-1 text-sm" htmlFor={ids.title}>
        <span className="font-medium text-zinc-800">Title</span>
        <input
          id={ids.title}
          name="title"
          required
          aria-invalid={failed || undefined}
          aria-describedby={failed ? errorId : undefined}
          maxLength={120}
          defaultValue={title}
          className="rounded-md border border-zinc-300 px-3 py-2"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm" htmlFor={ids.date}>
        <span className="font-medium text-zinc-800">Capture date (beach local)</span>
        <input
          id={ids.date}
          type="date"
          name="capture_local_date"
          required
          aria-invalid={failed || undefined}
          aria-describedby={failed ? errorId : undefined}
          defaultValue={captureLocalDate}
          readOnly={captureLocked}
          disabled={captureLocked}
          className="rounded-md border border-zinc-300 px-3 py-2 disabled:bg-zinc-100"
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.start}>
          <span className="font-medium text-zinc-800">Window start</span>
          <input
            id={ids.start}
            type="time"
            name="capture_start_local"
            required
            aria-invalid={failed || undefined}
            aria-describedby={failed ? errorId : undefined}
            defaultValue={startLocal}
            readOnly={captureLocked}
            disabled={captureLocked}
            className="rounded-md border border-zinc-300 px-3 py-2 disabled:bg-zinc-100"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.end}>
          <span className="font-medium text-zinc-800">Window end</span>
          <input
            id={ids.end}
            type="time"
            name="capture_end_local"
            required
            aria-invalid={failed || undefined}
            aria-describedby={failed ? errorId : undefined}
            defaultValue={endLocal}
            readOnly={captureLocked}
            disabled={captureLocked}
            className="rounded-md border border-zinc-300 px-3 py-2 disabled:bg-zinc-100"
          />
        </label>
      </div>
      {captureLocked ? (
        <p className="text-xs text-zinc-500">
          Capture date and window are locked because media in this drop is under
          review or already published. Title and default visibility can still
          change.
        </p>
      ) : null}
      <fieldset className="space-y-2 text-sm">
        <legend className="font-medium text-zinc-800">Default visibility</legend>
        <label className="flex items-center gap-2" htmlFor={ids.private}>
          <input
            id={ids.private}
            type="radio"
            name="default_visibility"
            value="private"
            defaultChecked={defaultVisibility !== "public"}
          />
          Private
        </label>
        <label className="flex items-center gap-2" htmlFor={ids.public}>
          <input
            id={ids.public}
            type="radio"
            name="default_visibility"
            value="public"
            defaultChecked={defaultVisibility === "public"}
          />
          Intend public (per-file moderation still required)
        </label>
      </fieldset>
      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Saving…" : "Save drop"}
      </button>
      {state?.message ? (
        <p
          id={errorId}
          role={state.ok ? "status" : "alert"}
          className={`text-sm ${state.ok ? "text-emerald-800" : "text-red-700"}`}
        >
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
