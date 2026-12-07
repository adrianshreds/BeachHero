"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import {
  differentEmailAction, emailCodeAction, passwordSignInAction, verifyCodeAction, type AuthState,
} from "@/app/actions/auth";
import { CodeEntry } from "../code-entry";
import styles from "../auth-forms.module.css";

/**
 * Email code first, a password second. `awaitingCode` is true when this browser asked for a code a moment ago:
 * it comes from the code cookie alone (never from the address or from whether a code exists), so the page looks
 * the same for every address and a reload brings the person back to typing the code.
 */
export function LoginForms({ next, awaitingCode, waitSeconds }: { next: string; awaitingCode: boolean; waitSeconds: number }) {
  const t = useTranslations();
  const [asked, ask, asking] = useActionState<AuthState, FormData>(emailCodeAction, {});
  const [signIn, signInWithPassword, signingIn] = useActionState<AuthState, FormData>(passwordSignInAction, {});
  const [email, setEmail] = useState("");
  const [, startTransition] = useTransition();
  const [dismissed, setDismissed] = useState<number | null>(null);
  const inCode = asked.step === "code" ? asked.at !== dismissed : awaitingCode && dismissed === null;
  // The send button is disabled while the code is on its way, which drops keyboard focus to the page.
  // When the answer arrives, focus goes to it so a keyboard or screen reader user lands on what happened.
  const answer = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (asked.error) answer.current?.focus(); }, [asked]);
  return (
    <>
      {inCode ? (
        <CodeEntry verify={verifyCodeAction} resend={emailCodeAction} next={asked.next ?? next} email={email || undefined}
          initialWait={asked.waitSeconds ?? waitSeconds}
          different={
            <form action={async () => { await differentEmailAction(); setDismissed(asked.at ?? -1); }}>
              <button type="submit" className={styles.linkButton}>{t("codeDifferentEmail")}</button>
            </form>
          } />
      ) : (
        <form className={`stack ${styles.form}`} action={ask} aria-label={t("emailSignIn")}>
          <input type="hidden" name="next" value={next} />
          <label>
            {t("email")}
            <input type="email" name="email" autoComplete="email" maxLength={254} required value={email}
              onChange={(event) => setEmail(event.target.value)} />
          </label>
          {asked.error ? <p className="error" role="alert" ref={answer} tabIndex={-1}>{t(asked.error)}</p> : null}
          <button type="submit" disabled={asking}>{asking ? t("sending") : t("continueWithEmail")}</button>
        </form>
      )}

      <details className={styles.passwordOption}>
        <summary>{t("usePassword")}</summary>
        <p className="muted">{t("passwordHelp")}</p>
        <form className={`stack ${styles.form}`} action={signInWithPassword} aria-label={t("passwordSignIn")}>
          <input type="hidden" name="next" value={next} />
          <label>
            {t("email")}
            <input type="email" name="email" autoComplete="email" maxLength={254} required value={email}
              onChange={(event) => setEmail(event.target.value)} />
          </label>
          <label>
            {t("password")}
            <input type="password" name="password" autoComplete="current-password" required />
          </label>
          {signIn.error ? <p className="error" role="alert">{t(signIn.error)}</p> : null}
          <button type="submit" className="secondary" disabled={signingIn}>
            {signingIn ? t("signingIn") : t("signIn")}
          </button>
          <button type="button" className={styles.linkButton} disabled={asking} onClick={() => startTransition(() => {
            // The same code as signing in, asked for the address typed above; it lands on Settings.
            const data = new FormData();
            data.set("email", email);
            data.set("next", next);
            data.set("forgot", "1");
            ask(data);
          })}>
            {t("forgotPassword")}
          </button>
        </form>
      </details>
    </>
  );
}
