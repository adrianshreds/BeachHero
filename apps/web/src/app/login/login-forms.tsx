"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState, useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import {
  differentEmailAction, emailCodeAction, passwordSignInAction, resendCodeAction, verifyCodeAction, type AuthState,
} from "@/app/actions/auth";
import { CodeEntry } from "../code-entry";
import { LoadAlert } from "./load-alert";
import styles from "../auth-forms.module.css";
import loginStyles from "./login.module.css";
import type { LoginError } from "@/lib/auth-links";

const ADDRESS_KEY = "bh-code-address";
const noSubscription = () => () => {};
/** This tab's session storage, which a browser may refuse (storage turned off): then nothing is kept. */
// As long as the code it is for: five minutes (CODE_TTL_SECONDS), counted from the request.
const KEPT_MS = 5 * 60_000;
const tab = {
  /** The kept entry as stored (a stable string while it is valid), or "" when there is none or it has run out. */
  get: () => {
    try {
      const raw = sessionStorage.getItem(ADDRESS_KEY) ?? "";
      const entry = raw ? JSON.parse(raw) as { email?: unknown; until?: unknown } : null;
      if (entry && typeof entry.email === "string" && typeof entry.until === "number" && entry.until > Date.now()) return raw;
      if (raw) sessionStorage.removeItem(ADDRESS_KEY);
    } catch { /* storage off, or not an entry of ours */ }
    return "";
  },
  set: (value: string) => { try { sessionStorage.setItem(ADDRESS_KEY, value); } catch { /* not kept */ } },
  remove: () => { try { sessionStorage.removeItem(ADDRESS_KEY); } catch { /* nothing kept */ } },
};
const keptEmail = (raw: string) => (raw ? (JSON.parse(raw) as { email: string }).email : "");

/**
 * Email code first, a password second. `awaitingCode` is true when this browser asked for a code a moment ago:
 * it comes from the code cookie alone (never from the address or from whether a code exists), so the page looks
 * the same for every address and a reload brings the person back to typing the code.
 */
export function LoginForms({ next, awaitingCode, waitSeconds, refused, showGoogle, googleEmail }: {
  next: string; awaitingCode: boolean; waitSeconds: number;
  showGoogle: boolean;
  googleEmail?: string;
  refused?: LoginError;
}) {
  const t = useTranslations();
  const [asked, ask, asking] = useActionState<AuthState, FormData>(emailCodeAction, {});
  const [signIn, signInWithPassword, signingIn] = useActionState<AuthState, FormData>(passwordSignInAction, {});
  const [email, setEmail] = useState(googleEmail ?? "");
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
  // Kept in this tab's session storage (sent nowhere until the person presses "Send a new code"), so that after a
  // reload a resend still has an address when no code row holds one, as when the first email could not be sent.
  // It runs out with the code (five minutes after the request) and is removed when the tab closes, when the
  // person goes back to the address form, and when this page is left (signed in).
  // Read after hydration only: the server has no tab storage, so the first render matches the server's.
  const keptEntry = useSyncExternalStore(noSubscription, tab.get, () => "");
  const kept = keptEntry ? keptEmail(keptEntry) : "";
  useEffect(() => {
    if (!inCode) {
      tab.remove();
      return;
    }
    if (asked.step === "code" && email) tab.set(JSON.stringify({ email, until: (asked.at ?? 0) + KEPT_MS }));
    else if (keptEntry) tab.set(keptEntry);
    return tab.remove;
  }, [inCode, asked, email, keptEntry]);
  // The destination of the code being typed (Settings, for a forgotten password) is put in the address bar, so a
  // reload keeps it: the code typed after a reload, and a resend's new email, land where the request said.
  // A refused button's message stays in the address bar (through a reload, and back on the address form) until a
  // request made on this page has moved on to typing a code; a code this browser was already waiting for does not
  // end it.
  const requested = asked.step === "code" && asked.at !== dismissed;
  useEffect(() => {
    if (!inCode) return;
    const destination = asked.next ?? next;
    const url = new URL(window.location.href);
    if (url.searchParams.get("next") === destination && !(requested && url.searchParams.has("error"))) return;
    url.searchParams.set("next", destination);
    if (requested) url.searchParams.delete("error");
    window.history.replaceState(window.history.state, "", url);
  }, [inCode, requested, asked.next, next]);
  const codeError = last === "code" ? asked.error : undefined;
  const forgotError = last === "forgot" ? asked.error : undefined;
  const passwordError = last === "password" ? signIn.error : undefined;
  return (
    <>
      {/* The button was refused before anything was looked up or used: say how to go on, with no address and no
          email sent, for the step this browser is on. On the address form, the form sends a new code for this
          browser when the person asks (the usual limits). If this browser is waiting for a code of its own, that
          code stays: type it, or start over with "Use a different email" (which drops it, by choice). The message
          goes once a request made here has moved on to typing a code. One alert element throughout, so it is
          focused once, when the page loads. */}
      {refused && asked.step !== "code" ? (
        refused === "browser" ? (
          <LoadAlert>
            <p><strong>{t("linkOtherBrowser")}</strong></p>
            <ul className={styles.recovery}>
              <li>{t("linkOtherBrowserBack")}</li>
              <li>{t(inCode ? "linkOtherBrowserPending" : "linkOtherBrowserFresh")}</li>
            </ul>
          </LoadAlert>
        ) : <LoadAlert><p>{t(refused === "google" ? "googleSignInError"
          : refused === "google-cancelled" ? "googleSignInCancelled"
            : refused === "google-verify-email" ? "googleVerifyEmail" : "expiredLink")}</p></LoadAlert>
      ) : null}
      {showGoogle && !inCode && !googleEmail ? (
        <div className={loginStyles.providers}>
          <form action={`/auth/google?${new URLSearchParams({ next })}`} method="post">
            <button type="submit" className={`secondary ${loginStyles.googleButton}`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- Google's approved mark at its fixed button size */}
              <img src="/coastal/google-sign-in.png" width={18} height={18} alt="" />
              {t("continueWithGoogle")}
            </button>
          </form>
          <div className={loginStyles.divider}><span>{t("signInOr")}</span></div>
        </div>
      ) : null}
      {inCode ? (
        <CodeEntry verify={verifyCodeAction} resend={resendCodeAction} next={asked.next ?? next} email={email || kept || undefined}
          focusOnOpen={!(refused && asked.step !== "code")}
          initialWait={asked.waitSeconds ?? waitSeconds}
          different={
            <form action={async () => {
              await differentEmailAction();
              tab.remove();
              setLast("code");
              setDismissed(asked.at ?? -1);
            }}>
              <button type="submit" className={styles.linkButton}>{t("codeDifferentEmail")}</button>
            </form>
          } />
      ) : (
        <form className={`stack ${styles.form}`} action={ask} onSubmit={() => setLast("code")} aria-label={t("emailSignIn")}>
          <input type="hidden" name="next" value={next} />
          <label>
            {t("email")}
            <input ref={emailField} type="email" name="email" autoComplete="email" maxLength={254} required value={email}
              onChange={(event) => setEmail(event.target.value)} aria-invalid={codeError ? true : undefined}
              aria-describedby={codeError ? "email-signin-error" : undefined} />
          </label>
          {codeError ? <p key={asked.at} id="email-signin-error" className="error" role="alert" ref={answer} tabIndex={-1}>{t(codeError)}</p> : null}
          <button type="submit" disabled={asking}>{asking ? t("sending") : t("continueWithEmail")}</button>
        </form>
      )}

      <details className={`${styles.passwordOption} ${loginStyles.passwordOption}`}>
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
