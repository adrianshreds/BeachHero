"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { deleteAccountAction, type OwnerDeletionState } from "@/app/actions/owner-deletion";
import { useReliableForm } from "@/components/use-reliable-submit";

/** TES-3: permanent account deletion, confirmed by typing DELETE. */
export function DeleteAccountForm() {
  const router = useRouter();
  const { state, pending, onSubmit } = useReliableForm(deleteAccountAction);
  const redirectTo = state.ok ? (state as OwnerDeletionState).redirectTo : undefined;
  // The account is gone but a file cleanup is still open: nothing to retry here.
  const finished = state.ok || (state as OwnerDeletionState).accountDeleted === true;
  useEffect(() => {
    if (redirectTo) {
      router.replace(redirectTo);
      router.refresh();
    }
  }, [redirectTo, router]);

  return (
    <form onSubmit={onSubmit} aria-busy={pending} className="mt-4 space-y-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-zinc-800">Type DELETE to confirm</span>
        <input
          name="confirmation"
          autoComplete="off"
          required
          className="rounded-md border border-zinc-300 px-3 py-2"
        />
      </label>
      <p role="status" aria-live="polite" className="text-sm text-emerald-800">
        {pending ? "Deleting…" : state.ok ? state.message : null}
      </p>
      <p role="alert" className="text-sm text-red-800">
        {!pending && !state.ok ? state.message : null}
      </p>
      <button
        type="submit"
        disabled={pending || finished}
        className="rounded-md border border-red-700 px-3 py-2 text-sm font-medium text-red-800 disabled:opacity-60"
      >
        {pending ? "Deleting…" : "Delete my account"}
      </button>
    </form>
  );
}
