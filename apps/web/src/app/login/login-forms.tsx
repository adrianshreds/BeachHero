"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import {
  differentEmailAction, emailCodeAction, passwordSignInAction, resendCodeAction, verifyCodeAction, type AuthState,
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
  // Which form the last answer is about, so an error shows next to the button that caused it, and only one shows.
  const [last, setLast] = useState<"code" | "password" | "forgot">("code");
  const inCode = asked.step === "code" ? asked.at !== dismissed : awaitingCode && dismissed === null;
  // The send button is disabled while the code is on its way, which drops keyboard focus to the page.
  // When the answer arrives, focus goes to it so a keyboard or screen reader user lands on what happened.
  const answer = useRef<HTMLParagraphElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const passwordEmail = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!asked.error) return;
    if (last === "forgot") passwordEmail.current?.focus();
    else answer.current?.focus();
  }, [asked, last]);
  // The sign-in button is disabled while checking, which drops focus to the page: after an error, back to the password.
  const passwordField = useRef<HTMLInputElement>(null);
  useEffect(() => { if (signIn.error) passwordField.current?.focus(); }, [signIn]);
  // Back from the code step: focus goes to the address field, not to the page.
  useEffect(() => { if (dismissed !== null) emailField.current?.focus(); }, [dismissed]);
  const codeError = last === "code" ? asked.error : undefined;
  const forgotError = last === "forgot" ? asked.error : undefined;
  const passwordError = last === "password" ? signIn.error : undefined;
  return (
    <>
      {inCode ? (
        <CodeEntry verify={verifyCodeAction} resend={resendCodeAction} next={asked.next ?? next} email={email || undefined}
          initialWait={asked.waitSeconds ?? waitSeconds}
          different={
            <form action={async () => { await differentEmailAction(); setLast("code"); setDismissed(asked.at ?? -1); }}>
              <button type="submit" className={styles.linkButton}>{t("codeDifferentEmail")}</button>
            </form>
          } />
      ) : (
        <form className={`stack ${styles.form}`} action={ask} onSubmit={() => setLast("code")} aria-label={t("emailSignIn")}>
          <input type="hidden" name="next" value={next} />
          <label>
            {t("email")}
            <input ref={emailField} type="email" name="email" autoComplete="email" maxLength={254} required value={email}
              onChange={(event) => setEmail(event.target.value)} aria-invalid={codeError ? true : undefined} />
          </label>
          {codeError ? <p key={asked.at} className="error" role="alert" ref={answer} tabIndex={-1}>{t(codeError)}</p> : null}
          <button type="submit" disabled={asking}>{asking ? t("sending") : t("continueWithEmail")}</button>
        </form>
      )}

      <details className={styles.passwordOption}>
        <summary>{t("usePassword")}</summary>
        <p className="muted">{t("passwordHelp")}</p>
        <form className={`stack ${styles.form}`} action={signInWithPassword} onSubmit={() => setLast("password")}
          aria-label={t("passwordSignIn")}>
          <input type="hidden" name="next" value={next} />
          <label>
            {t("email")}
            <input ref={passwordEmail} type="email" name="email" autoComplete="email" maxLength={254} required value={email}
              onChange={(event) => setEmail(event.target.value)} aria-invalid={forgotError ? true : undefined}
              aria-describedby={forgotError ? "forgot-error" : undefined} />
          </label>
          <label>
            {t("password")}
            <input ref={passwordField} type="password" name="password" autoComplete="current-password" required
              aria-invalid={passwordError ? true : undefined} aria-describedby={passwordError ? "password-signin-error" : undefined} />
          </label>
          {passwordError ? <p key={signIn.at} className="error" id="password-signin-error" role="alert">{t(passwordError)}</p> : null}
          <button type="submit" className="secondary" disabled={signingIn}>
            {signingIn ? t("signingIn") : t("signIn")}
          </button>
          {forgotError ? <p key={asked.at} className="error" id="forgot-error" role="alert">{t(forgotError)}</p> : null}
          <button type="button" className={styles.linkButton} disabled={asking} onClick={() => {
            setLast("forgot");
            startTransition(() => {
              // The same code as signing in, asked for the address typed above; it lands on Settings.
              const data = new FormData();
              data.set("email", email);
              data.set("next", next);
              data.set("forgot", "1");
              ask(data);
            });
          }}>
            {t("forgotPassword")}
          </button>
        </form>
      </details>
    </>
  );
}
