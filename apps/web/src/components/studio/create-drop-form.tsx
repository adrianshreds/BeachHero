"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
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

  useEffect(() => {
    if (state?.ok && state.redirectTo) {
      router.push(state.redirectTo);
    }
  }, [state, router]);

  // Beach-local today; never a guessed zone (blank date when unknown).
  const todayZone = beaches[0]?.timezone;
  const today = todayZone
    ? new Intl.DateTimeFormat("en-CA", {
        timeZone: todayZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date())
    : "";

  return (
    <form action={action} className="space-y-5">
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-zinc-800">Title</span>
        <input
          name="title"
          required
          maxLength={120}
          placeholder="Morning glass at Rincon"
          className="rounded-md border border-zinc-300 px-3 py-2"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-zinc-800">Beach</span>
        <select
          name="beach_id"
          required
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

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-zinc-800">Capture date (beach local)</span>
        <input
          type="date"
          name="capture_local_date"
          required
          defaultValue={today}
          className="rounded-md border border-zinc-300 px-3 py-2"
        />
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Window start (local)</span>
          <input
            type="time"
            name="capture_start_local"
            required
            defaultValue="07:00"
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-800">Window end (local)</span>
          <input
            type="time"
            name="capture_end_local"
            required
            defaultValue="10:00"
            className="rounded-md border border-zinc-300 px-3 py-2"
          />
        </label>
      </div>

      <fieldset className="space-y-2 text-sm">
        <legend className="font-medium text-zinc-800">Default visibility</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="default_visibility" value="private" defaultChecked />
          Private (default)
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="default_visibility" value="public" />
          Intend public gallery (still requires moderation per file)
        </label>
      </fieldset>

      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Creating…" : "Create Surf Drop"}
      </button>

      {state?.message ? (
        <p
          role="status"
          className={`text-sm ${state.ok ? "text-emerald-800" : "text-red-700"}`}
        >
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
