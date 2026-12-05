"use client";

import { useLocale, useTranslations } from "@/lib/i18n/client";
import { useActionState, useLayoutEffect, useRef, type SubmitEvent } from "react";
import Link from "next/link";
import { setShakaAction, type ShakaSummary } from "@/app/actions/shakas";
import { plural } from "@/lib/i18n/messages";
import { loginPath } from "@/lib/auth-links";

type Props = {
  mediaId: string;
  guest: boolean;
  summary: ShakaSummary | null;
};

export function CaptureShaka({ mediaId, guest, summary }: Props) {
  const t = useTranslations();
  const locale = useLocale();
  const [state, action, pending] = useActionState(
    setShakaAction.bind(null, mediaId),
    {},
    `/media/${mediaId}`,
  );
  const submitting = useRef(false);
  // Lock immediately in the submit handler and release after React settles.
  // The same button stays focusable through both submission and retry.
  useLayoutEffect(() => {
    if (!pending) submitting.current = false;
  }, [pending, state]);

  function guardSubmit(event: SubmitEvent<HTMLFormElement>) {
    if (pending || submitting.current) event.preventDefault();
    else submitting.current = true;
  }

  const active = summary?.viewer_has_shaka;
  const count = summary?.shaka_count;
  return (
    <div className="capture-shaka">
      {guest ? (
        <Link className="button secondary" href={loginPath(`/media/${mediaId}`)} prefetch={false}>
          <span aria-hidden="true">🤙</span> {t("shakaSignIn")}
        </Link>
      ) : (
        <form action={action} onSubmit={guardSubmit}>
          <input type="hidden" name="active" value={active === undefined ? "retry" : String(!active)} />
          <button type="submit" className="secondary" aria-pressed={active} aria-disabled={pending} aria-busy={pending}>
            <span aria-hidden="true">🤙</span> {active === undefined ? t("shakaRetry") : t("shaka")}
            {active ? <span aria-hidden="true">✓</span> : null}
          </button>
        </form>
      )}
      <span role="status" className="muted">
        {count === undefined ? t("shakaCountFailed") : plural(locale, count, "shakaOne", "shakaOther")}
      </span>
      {state.message ? <p className="error" role="alert">{t(state.message)}</p> : null}
    </div>
  );
}
