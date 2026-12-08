"use client";

import { useActionState } from "react";
import { setPinAction, type PinActionState } from "@/app/actions/pins";
import { useTranslations } from "@/lib/i18n/client";

type Props = { mediaId: string; back: string; pinned: boolean; title: string };

/** Owner-only pin control. The server checks ownership and eligibility again on every write. */
export function PinButton({ mediaId, back, pinned, title }: Props) {
  const t = useTranslations();
  const [state, action, pending] = useActionState<PinActionState, FormData>(setPinAction.bind(null, mediaId, back), {});
  return (
    <form action={action} className="pin-control">
      <input type="hidden" name="pinned" value={String(!pinned)} />
      <button type="submit" className="secondary pin-button" aria-label={t(pinned ? "unpinLabel" : "pinLabel", { title })}
        aria-busy={pending} disabled={pending}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v6" strokeLinejoin="round" />
        </svg>
        {t(pinned ? "unpin" : "pin")}
      </button>
      {state.message ? <p className="error" role="alert">{t(state.message)}</p> : null}
    </form>
  );
}
