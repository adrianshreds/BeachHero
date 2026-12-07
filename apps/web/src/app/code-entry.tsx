"use client";

import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import type { AuthState } from "@/app/actions/auth";
import { useTranslations } from "@/lib/i18n/client";
import styles from "./auth-forms.module.css";

type Action = (previous: AuthState, formData: FormData) => Promise<AuthState>;

// The pause before another code can be asked for. It restarts from the server's answer (the key changes with every
// answer), and it announces only the two things a person needs: that they have to wait, and that they no longer do.
function Resend({ seconds, pending, children }: { seconds: number; pending: boolean; children: (waiting: boolean) => ReactNode }) {
  const t = useTranslations();
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  const waiting = left > 0 || pending;
  return (
    <>
      {children(waiting)}
      <p className={`muted ${styles.hint}`} role="status">{left > 0 ? t("codeResendIn", { seconds: left }) : t("codeResendReady")}</p>
    </>
  );
}

/**
 * The page where a typed code is accepted, for signing in and for confirming the email in Settings. The code is
 * checked on the server against this browser's own cookie, so it works when the email was read on another device.
 */
export function CodeEntry({ verify, resend, next, email, initialWait, different, level = 2 }: {
  level?: 2 | 3; verify: Action; resend: Action; next?: string; email?: string; initialWait: number; different?: ReactNode;
}) {
  const t = useTranslations();
  const [typed, check, checking] = useActionState<AuthState, FormData>(verify, {});
  const [again, ask, asking] = useActionState<AuthState, FormData>(resend, {});
  const input = useRef<HTMLInputElement>(null);
  const Heading = level === 2 ? "h2" : "h3";
  // Focus lands on the field when the step opens and again after a wrong code, so a keyboard or screen-reader
  // person is back where they type, with the error read out as an alert.
  useEffect(() => { input.current?.focus(); }, [typed]);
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
            aria-describedby={typed.error ? "code-notice code-hint code-error" : "code-notice code-hint"}
            aria-invalid={typed.error ? true : undefined} />
        </label>
        <p className={`muted ${styles.hint}`} id="code-hint">{t("codeHint")}</p>
        {typed.error ? <p className="error" id="code-error" role="alert">{t(typed.error)}</p> : null}
        <button type="submit" disabled={checking}>{checking ? t("signingIn") : t("codeSubmit")}</button>
      </form>
      <form className={`stack ${styles.form}`} action={ask}>
        {email ? <input type="hidden" name="email" value={email} /> : null}
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <Resend key={again.at ?? 0} seconds={again.waitSeconds ?? initialWait} pending={asking}>
          {(waiting) => <button type="submit" className="secondary" disabled={waiting}>{t("codeResend")}</button>}
        </Resend>
      </form>
      {different}
    </div>
  );
}
