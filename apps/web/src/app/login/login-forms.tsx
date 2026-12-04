"use client";

import { useActionState } from "react";
import { emailLinkAction, passwordSignInAction, type AuthState } from "@/app/actions/auth";
import styles from "../auth-forms.module.css";

export function LoginForms({ next }: { next: string }) {
  const [link, sendLink, sending] = useActionState<AuthState, FormData>(emailLinkAction, {});
  const [signIn, signInWithPassword, signingIn] = useActionState<AuthState, FormData>(passwordSignInAction, {});
  return (
    <>
      <form className={`stack ${styles.form}`} action={sendLink} aria-label="Sign in with an email link">
        <input type="hidden" name="next" value={next} />
        <label>
          Email
          <input type="email" name="email" autoComplete="email" maxLength={254} required />
        </label>
        <label>
          <input type="checkbox" name="linkExisting" value="yes" /> Link my existing BeachHero account
        </label>
        {link.error ? <p className="error" role="alert">{link.error}</p> : null}
        {link.info ? <p className="notice" role="status">{link.info}</p> : null}
        <button type="submit" disabled={sending}>{sending ? "Sending…" : "Send sign-in link"}</button>
      </form>

      <details className={styles.passwordOption}>
        <summary>Use a password</summary>
        <p className="muted">Use this if you enabled password sign-in in Settings.</p>
        <form className={`stack ${styles.form}`} action={signInWithPassword} aria-label="Sign in with a password">
          <input type="hidden" name="next" value={next} />
          <label>
            Email
            <input type="email" name="email" autoComplete="email" maxLength={254} required />
          </label>
          <label>
            Password
            <input type="password" name="password" autoComplete="current-password" required />
          </label>
          {signIn.error ? <p className="error" role="alert">{signIn.error}</p> : null}
          <button type="submit" className="secondary" disabled={signingIn}>
            {signingIn ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </details>
    </>
  );
}
