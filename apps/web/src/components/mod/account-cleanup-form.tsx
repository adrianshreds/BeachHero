"use client";

import { finishAccountCleanupsAction } from "@/app/actions/account-cleanup";
import { primaryButtonClass } from "@/components/ui-links";
import { useReliableForm } from "@/components/use-reliable-submit";

/** TES-3 retry: finish removing the stored files of accounts that were deleted. */
export function AccountCleanupForm() {
  const { state, pending, onSubmit } = useReliableForm(finishAccountCleanupsAction);
  return (
    <form onSubmit={onSubmit} aria-busy={pending} className="mt-4 space-y-2">
      <p role="status" aria-live="polite" className="text-sm text-emerald-800">
        {pending ? "Removing files…" : state.ok ? state.message : null}
      </p>
      <p role="alert" className="text-sm text-red-800">
        {!pending && !state.ok ? state.message : null}
      </p>
      <button type="submit" className={primaryButtonClass} disabled={pending}>
        {pending ? "Removing files…" : "Finish file cleanup"}
      </button>
    </form>
  );
}
