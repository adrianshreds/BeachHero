"use client";

import { useReliableForm } from "@/components/use-reliable-submit";
import { primaryButtonClass } from "@/components/ui-links";
import { secureHiddenMediaAction, type HideMediaState } from "@/app/actions/moderation-reports";

/** Where the hidden item's stored file is, as far as anyone could confirm. */
export type SecureHiddenStorageState = "pending" | "unknown";

const NOTICE: Record<SecureHiddenStorageState, string> = {
  pending:
    "The stored file is not secured yet, so a link shared before the hide may still work. Retrying is safe and keeps the original.",
  // Storage checks failed: neither "secured" nor "not secured" is known.
  unknown:
    "We couldn’t confirm the file’s status. Previously shared links may still work. Use ‘Finish securing file’ to check again.",
};

/** TES-3 retry: finish moving a hidden item's private original out of the uploader's folder. */
export function SecureHiddenMediaForm({ mediaId, storageState }: { mediaId: string; storageState: SecureHiddenStorageState }) {
  const { state, pending, onSubmit } = useReliableForm(secureHiddenMediaAction);
  const errorMessage = !pending && !state.ok ? state.message : null;
  const statusMessage = pending ? "Securing…" : state.ok ? state.message : null;
  // A failed retry reports what it learned; until then use the page's check.
  const known = (!pending && !state.ok && (state as HideMediaState).storage) || storageState;

  // A confirmed retry drops the warning and the button in this render, without
  // waiting for a page refresh; the status line stays mounted so the success
  // message is announced.
  const secured = !pending && state.ok;

  return (
    <form onSubmit={onSubmit} aria-busy={pending} className={secured ? "space-y-2 border border-emerald-300 bg-emerald-50 p-4" : "space-y-2 border border-amber-300 bg-amber-50 p-4"}>
      <input type="hidden" name="media_id" value={mediaId} />
      {secured ? null : <p className="text-sm text-zinc-900" data-storage-state={known}>{NOTICE[known]}</p>}
      <p role="status" aria-live="polite" className="text-sm text-emerald-800">{statusMessage}</p>
      <p role="alert" className="text-sm text-red-800">{errorMessage}</p>
      {secured ? null : (
        <button type="submit" className={primaryButtonClass} disabled={pending}>
          {pending ? "Securing…" : "Finish securing file"}
        </button>
      )}
    </form>
  );
}
