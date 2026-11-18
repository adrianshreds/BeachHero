"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId } from "react";
import {
  createSurfDropAction,
  type StudioActionResult,
} from "@/app/actions/studio";
import { primaryButtonClass } from "@/components/ui-links";
import type { BeachOption } from "./single-upload-form";

type CreateDropFormProps = {
  beaches: BeachOption[];
};

const initial: StudioActionResult | null = null;

export function CreateDropForm({ beaches }: CreateDropFormProps) {
  const router = useRouter();
  const [state, action, pending] = useActionState(createSurfDropAction, initial);
  const base = `create-drop-${useId()}`;
  const errorId = `${base}-error`;
  const failed = state?.ok === false;
  const ids = {
    title: `${base}-title`,
    beach: `${base}-beach`,
    date: `${base}-capture-local-date`,
    start: `${base}-capture-start-local`,
    end: `${base}-capture-end-local`,
    private: `${base}-visibility-private`,
    public: `${base}-visibility-public`,
  };

  useEffect(() => {
    if (state?.ok && state.redirectTo) {
      router.push(state.redirectTo);
    }
  }, [state, router]);

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: beaches[0]?.timezone ?? "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  return (
    <form action={action} aria-busy={pending || undefined} className="space-y-5">
      <label className="flex flex-col gap-1 text-sm" htmlFor={ids.title}>
        <span className="font-medium text-zinc-800">Title</span>
        <input
          id={ids.title}
          name="title"
          required
          aria-invalid={failed || undefined}
          aria-describedby={failed ? errorId : undefined}
          maxLength={120}
          placeholder="Morning glass at Rincon"
          className="rounded-md border border-zinc-300 px-3 py-2"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm" htmlFor={ids.beach}>
        <span className="font-medium text-zinc-800">Beach</span>
        <select
          id={ids.beach}
          name="beach_id"
          required
          aria-invalid={failed || undefined}
          aria-describedby={failed ? errorId : undefined}
          defaultValue=""
          className="rounded-md border border-zinc-300 bg-white px-3 py-2"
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
        <span className="font-medium text-zinc-800">Capture date (beach local)</span>
        <input
          id={ids.date}
          type="date"
          name="capture_local_date"
          required
          aria-invalid={failed || undefined}
          aria-describedby={failed ? errorId : undefined}
          defaultValue={today}
          className="rounded-md border border-zinc-300 px-3 py-2"
        />
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.start}>
          <span className="font-medium text-zinc-800">Window start (local)</span>
          <input
            id={ids.start}
            type="time"
            name="capture_start_local"
            required
            aria-invalid={failed || undefined}
            aria-describedby={failed ? errorId : undefined}
            defaultValue="07:00"
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm" htmlFor={ids.end}>
          <span className="font-medium text-zinc-800">Window end (local)</span>
          <input
            id={ids.end}
            type="time"
            name="capture_end_local"
            required
            aria-invalid={failed || undefined}
            aria-describedby={failed ? errorId : undefined}
            defaultValue="10:00"
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
      </div>

      <fieldset className="space-y-2 text-sm">
        <legend className="font-medium text-zinc-800">Default visibility</legend>
        <label className="flex items-center gap-2" htmlFor={ids.private}>
          <input id={ids.private} type="radio" name="default_visibility" value="private" defaultChecked />
          Private (default)
        </label>
        <label className="flex items-center gap-2" htmlFor={ids.public}>
          <input id={ids.public} type="radio" name="default_visibility" value="public" />
          Intend public gallery (still requires moderation per file)
        </label>
      </fieldset>

      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Creating…" : "Create Surf Drop"}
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
