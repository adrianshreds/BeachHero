"use client";

import { useActionState } from "react";
import Link from "next/link";
import { setShakaAction, type ShakaActionState } from "@/app/actions/shakas";
import { loginPath } from "@/lib/auth-links";

type Props = {
  mediaId: string;
  guest: boolean;
  summary: ShakaActionState["summary"];
};

export function CaptureShaka({ mediaId, guest, summary }: Props) {
  const [state, action, pending] = useActionState(
    setShakaAction.bind(null, mediaId),
    { summary },
    `/media/${mediaId}`,
  );
  const active = Boolean(state.summary?.viewer_has_shaka);
  const count = state.summary?.shaka_count;
  return (
    <div className="capture-shaka">
      {guest ? (
        <Link className="button secondary" href={loginPath(`/media/${mediaId}`)} prefetch={false}>
          <span aria-hidden="true">🤙</span> Sign in to give a Shaka
        </Link>
      ) : (
        <form action={action}>
          <input type="hidden" name="active" value={String(!active)} />
          <button type="submit" className="secondary" aria-pressed={active} disabled={pending} aria-busy={pending}>
            <span aria-hidden="true">🤙</span> Shaka{active ? <span aria-hidden="true">✓</span> : null}
          </button>
        </form>
      )}
      <span role="status" className="muted">
        {count === undefined ? "Shaka count unavailable" : `${count} ${count === 1 ? "Shaka" : "Shakas"}`}
      </span>
      {state.message ? <p className="error" role="alert">{state.message}</p> : null}
    </div>
  );
}
