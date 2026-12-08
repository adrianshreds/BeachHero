"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import type { AuthState } from "@/app/actions/auth";
import { useTranslations } from "@/lib/i18n/client";
import styles from "./auth-forms.module.css";

type Action = (previous: AuthState, formData: FormData) => Promise<AuthState>;

/**
 * The pause before another code can be asked for. It restarts from every server answer (the key changes).
 * The visible countdown is plain text, not a live region, so a screen reader is not told every second. One
 * hidden status changes twice: when the pause starts (with "We sent you a new code." after a resend) and when
 * it ends. The button stays focusable during the pause (aria-disabled), so keyboard focus never drops to the page.
 */
function Resend({ seconds, pending, sent, focus }: { seconds: number; pending: boolean; sent: boolean; focus: boolean }) {
  const t = useTranslations();
  const [left, setLeft] = useState(seconds);
  const button = useRef<HTMLButtonElement>(null);
  // A new answer makes a new countdown (and button); if the old button had keyboard focus, the new one takes it.
  useEffect(() => { if (focus) button.current?.focus(); }, [focus]);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  const waiting = left > 0 || pending;
  const start = `${sent ? `${t("codeResent")} ` : ""}${t("codeResendIn", { seconds })}`;
  return (
    <>
      {/* While waiting it is a plain button that does nothing (and keeps focus); after the pause it submits. */}
      <button ref={button} type={waiting ? "button" : "submit"} className="secondary" aria-disabled={waiting || undefined}>
        {t("codeResend")}
      </button>
      <p className={`muted ${styles.hint}`} aria-hidden="true">{left > 0 ? t("codeResendIn", { seconds: left }) : t("codeResendReady")}</p>
      <p className="visually-hidden" role="status">{left > 0 ? start : t("codeResendReady")}</p>
    </>
  );
}

/**
 * The page where a typed code is accepted, for signing in and for confirming the email in Settings. The code is
 * checked on the server against this browser's own cookie, so it works when the email was read on another device.
 */
export function CodeEntry({ verify, resend, next, email, initialWait, different, level = 2, focusOnOpen = true }: {
  level?: 2 | 3; verify: Action; resend: Action; next?: string; email?: string; initialWait: number; different?: ReactNode;
  /** False when a message above the step takes focus as the page opens (a refused email button). */
  focusOnOpen?: boolean;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [typed, check, checking] = useActionState<AuthState, FormData>(verify, {});
  const [again, ask, asking] = useActionState<AuthState, FormData>(resend, {});
  const input = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const [resendFocused, setResendFocused] = useState(false);
  const Heading = level === 2 ? "h2" : "h3";
  // A wrong-code message belongs to the code it was about: a new code clears it.
  const error = typed.error && (typed.at ?? 0) > (again.sent ? again.at ?? 0 : 0) ? typed.error : undefined;
  // "Try again in a moment" is about the server, not the code typed: the field is not marked wrong.
  const invalid = error !== undefined && error !== "signInBusy";
  // Focus lands on the field when the step opens and again after a wrong code, so a keyboard or screen-reader
  // person is back where they type, with the error read out as an alert.
  // (Not when the page opens with a message above the step, which takes focus itself; after an answer, always.)
  // "Try again in a moment" is the one answer that is not about what was typed: focus goes to the message itself
  // (the same pattern as a message the page opens with). The field stays as it was, one step back with Shift+Tab.
  useEffect(() => {
    if (typed.at !== undefined && typed.error === "signInBusy") alert.current?.focus();
    else if (focusOnOpen || typed.at !== undefined) input.current?.focus();
  }, [typed, focusOnOpen]);
  // The emailed button may have been used in another tab (webmail opens it in a new one). Coming back to this
  // tab asks the server again, which moves a person who is now signed in (or confirmed) on.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") router.refresh(); };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [router]);
  return (
    <div className="stack">
      <form className={`stack ${styles.form}`} action={check} aria-labelledby="code-heading">
        <Heading id="code-heading">{t("codeHeading")}</Heading>
        <p className="muted" id="code-notice">{t("codeNotice")}</p>
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <label>
          {t("codeLabel")}
          <input ref={input} name="code" className={styles.code} type="text" inputMode="text" autoComplete="one-time-code"
            autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={24} required
            aria-describedby={error ? "code-notice code-hint code-error" : "code-notice code-hint"}
            aria-invalid={invalid || undefined} />
        </label>
        <p className={`muted ${styles.hint}`} id="code-hint">{t("codeHint")}</p>
        {/* A new element for every answer, so the same message twice is announced twice. */}
        {error ? <p key={typed.at} ref={alert} className="error" id="code-error" role="alert"
          tabIndex={error === "signInBusy" ? -1 : undefined}>{t(error)}</p> : null}
        <button type="submit" disabled={checking}>{checking ? t("signingIn") : t("codeSubmit")}</button>
      </form>
      <form className={`stack ${styles.form}`} action={ask}
        onSubmit={() => setResendFocused(document.activeElement instanceof HTMLButtonElement)}>
        {email ? <input type="hidden" name="email" value={email} /> : null}
        {next ? <input type="hidden" name="next" value={next} /> : null}
        {again.error ? <p key={again.at} className="error" role="alert">{t(again.error)}</p> : null}
        <Resend key={again.at ?? 0} seconds={again.waitSeconds ?? initialWait} pending={asking} sent={again.sent === true}
          focus={again.at !== undefined && resendFocused} />
      </form>
      {different}
    </div>
  );
}
