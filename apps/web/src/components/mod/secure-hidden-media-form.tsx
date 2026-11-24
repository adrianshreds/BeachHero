"use client";

import { useReliableForm } from "@/components/use-reliable-submit";
import { primaryButtonClass } from "@/components/ui-links";
import { secureHiddenMediaAction } from "@/app/actions/moderation-reports";

/** TES-3 retry: finish moving a hidden item's private original out of the uploader's folder. */
export function SecureHiddenMediaForm({ mediaId }: { mediaId: string }) {
  const { state, pending, onSubmit } = useReliableForm(secureHiddenMediaAction);
  const errorMessage = !pending && !state.ok ? state.message : null;
  const statusMessage = pending ? "Securing…" : state.ok ? state.message : null;

  return (
    <form onSubmit={onSubmit} aria-busy={pending} className="space-y-2 border border-amber-300 bg-amber-50 p-4">
      <input type="hidden" name="media_id" value={mediaId} />
      <p className="text-sm text-zinc-900">
        The stored file is not secured yet, so a link shared before the hide may still work.
        Retrying is safe and keeps the original.
      </p>
      <p role="status" aria-live="polite" className="text-sm text-emerald-800">{statusMessage}</p>
      <p role="alert" className="text-sm text-red-800">{errorMessage}</p>
      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Securing…" : "Finish securing file"}
      </button>
    </form>
  );
}
