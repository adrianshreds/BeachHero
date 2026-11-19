"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { setMediaShakaAction } from "@/app/actions/media-shaka";
import { OFFLINE_SUBMIT_MESSAGE, useSubmissionLock } from "@/components/use-reliable-submit";
import { secondaryButtonClass } from "@/components/ui-links";
import {
  SHAKA_FAILED_MESSAGE,
  SHAKA_SIGN_IN_MESSAGE,
  SHAKA_UNAVAILABLE_MESSAGE,
  shakaCountLabel,
  shakaPanelView,
  type ShakaSummary,
} from "@/lib/media/shaka-summary";

type MediaShakaProps = {
  mediaId: string;
  initialSummary: ShakaSummary;
  signedIn: boolean;
  /** Safe sign-in link that returns to this viewer. */
  signInHref: string;
};

/**
 * HERO-81: one shaka per signed-in account per published item. Recognition
 * only: no points, rankings or identity are implied.
 */
export function MediaShaka({ mediaId, initialSummary, signedIn, signInHref }: MediaShakaProps) {
  const lock = useSubmissionLock();
  const [summary, setSummary] = useState(initialSummary);
  const [closed, setClosed] = useState(false);
  // The server can report that the session is no longer a member (expired or anonymous).
  const [member, setMember] = useState(signedIn);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const base = `media-shaka-${useId()}`;
  const ids = { heading: `${base}-heading`, count: `${base}-count`, status: `${base}-status`, alert: `${base}-alert` };
  const intent = summary.viewerHasShaka ? "withdraw" : "give";
  const view = shakaPanelView({ closed, summary, member });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const acquired = lock.acquire();
    if (acquired === "busy") return;
    if (acquired === "offline") {
      setStatus(null);
      setAlert(OFFLINE_SUBMIT_MESSAGE);
      return;
    }
    setPending(true);
    setStatus(null);
    setAlert(null);
    try {
      const result = await setMediaShakaAction({ ok: false, message: null, summary: null }, new FormData(event.currentTarget));
      if (result.summary) setSummary(result.summary);
      if (!result.summary && (result.ok || result.message === SHAKA_UNAVAILABLE_MESSAGE)) {
        setClosed(true);
      }
      if (result.message === SHAKA_SIGN_IN_MESSAGE) setMember(false);
      if (result.ok) setStatus(result.message);
      else setAlert(result.message ?? SHAKA_FAILED_MESSAGE);
    } catch {
      setAlert(SHAKA_FAILED_MESSAGE);
    } finally {
      lock.release();
      setPending(false);
    }
  }

  return (
    <section aria-labelledby={ids.heading} className="flex flex-wrap items-center gap-3 border border-zinc-200 bg-white p-4">
      <h2 id={ids.heading} className="sr-only">
        Shakas
      </h2>
      {view.showCount ? (
        <p id={ids.count} className="text-sm font-medium text-zinc-900">
          <span aria-hidden>🤙 </span>
          {shakaCountLabel(summary.count)}
        </p>
      ) : null}
      {view.control === "owner-note" ? (
        <p className="text-xs text-zinc-500">Other members can give your media a shaka.</p>
      ) : view.control === "toggle" ? (
        <form onSubmit={onSubmit} aria-busy={pending}>
          <input type="hidden" name="media_id" value={mediaId} />
          <input type="hidden" name="intent" value={intent} />
          <button
            type="submit"
            className={`${secondaryButtonClass} min-h-11`}
            disabled={pending}
            aria-describedby={ids.count}
          >
            {pending ? "Saving…" : summary.viewerHasShaka ? "Withdraw shaka" : "Give a shaka"}
          </button>
        </form>
      ) : view.control === "sign-in" ? (
        <Link href={signInHref} className={`${secondaryButtonClass} min-h-11`}>
          Sign in to give a shaka
        </Link>
      ) : null}
      {/* Live regions stay mounted so screen readers announce later updates. */}
      <p id={ids.status} role="status" aria-live="polite" className="w-full text-sm text-emerald-800 empty:hidden">
        {status}
      </p>
      <p id={ids.alert} role="alert" className="w-full text-sm text-red-800 empty:hidden">
        {alert}
      </p>
    </section>
  );
}
