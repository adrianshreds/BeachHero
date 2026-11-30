"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { deleteHiddenUploadAction } from "@/app/actions/owner-deletion";
import { secondaryButtonClass } from "@/components/ui-links";
import { useReliableForm } from "@/components/use-reliable-submit";

/** TES-3: the owner permanently deletes an upload that moderation hid. */
export function DeleteHiddenUploadForm({ mediaId }: { mediaId: string }) {
  const router = useRouter();
  const { state, pending, onSubmit } = useReliableForm(deleteHiddenUploadAction);
  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form onSubmit={onSubmit} aria-busy={pending} className="space-y-2">
      <input type="hidden" name="media_id" value={mediaId} />
      <label className="flex items-start gap-2 text-xs text-zinc-700">
        <input type="checkbox" name="confirm" value="yes" required />
        <span>Permanently delete this hidden upload and its stored file. This cannot be undone.</span>
      </label>
      <p role="status" aria-live="polite" className="text-xs text-emerald-800">
        {pending ? "Deleting…" : state.ok ? state.message : null}
      </p>
      <p role="alert" className="text-xs text-red-800">
        {!pending && !state.ok ? state.message : null}
      </p>
      <button type="submit" className={secondaryButtonClass} disabled={pending || state.ok}>
        {pending ? "Deleting…" : "Delete upload"}
      </button>
    </form>
  );
}
