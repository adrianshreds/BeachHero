"use client";

import { useActionState } from "react";
import { sendSettingsLinkAction, setPasswordAction, type AuthState } from "@/app/actions/auth";
import { SIGN_UP_PASSWORD_HINT, SIGN_UP_PASSWORD_MIN_LENGTH } from "@/lib/auth-password";
import styles from "../auth-forms.module.css";

export function PasswordForm({ enabled, verified }: { enabled: boolean; verified: boolean }) {
  const [link, sendLink, sending] = useActionState<AuthState, FormData>(sendSettingsLinkAction, {});
  const [state, setPassword, pending] = useActionState<AuthState, FormData>(setPasswordAction, {});
  const describedBy = state.error ? "password-hint password-error" : "password-hint";
  if (!verified) {
    return (
      <form className={`stack ${styles.form}`} action={sendLink} aria-label="Verify email for password setup">
        <p className="muted">Confirm your email before saving a password.</p>
        {link.info ? <p className="notice" role="status">{link.info}</p> : null}
        <button type="submit" disabled={sending}>{sending ? "Sending…" : "Send verification link"}</button>
      </form>
    );
  }
  return (
    <form className={`stack ${styles.form}`} action={setPassword} aria-label="Set a password">
      <label>
        New password
        <input type="password" name="password" autoComplete="new-password"
          minLength={SIGN_UP_PASSWORD_MIN_LENGTH} aria-describedby={describedBy} required />
      </label>
      <p className={`muted ${styles.hint}`} id="password-hint">{SIGN_UP_PASSWORD_HINT}</p>
      <label>
        Confirm password
        <input type="password" name="confirm" autoComplete="new-password"
          minLength={SIGN_UP_PASSWORD_MIN_LENGTH} aria-describedby={state.error ? "password-error" : undefined} required />
      </label>
      {state.error ? <p className="error" id="password-error" role="alert">{state.error}</p> : null}
      <button type="submit" disabled={pending}>
        {pending ? "Saving…" : enabled ? "Change password" : "Enable password sign-in"}
      </button>
    </form>
  );
}
