"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState, useEffect, useRef } from "react";
import { sendSettingsCodeAction, setPasswordAction, verifySettingsCodeAction, type AuthState } from "@/app/actions/auth";
import { CodeEntry } from "../code-entry";
import { SIGN_UP_PASSWORD_MIN_LENGTH } from "@/lib/auth-password";
import styles from "../auth-forms.module.css";

export function PasswordForm({ enabled, verified, awaitingCode, waitSeconds, confirmed = false }: {
  enabled: boolean; verified: boolean; awaitingCode: boolean; waitSeconds: number; confirmed?: boolean;
}) {
  const t = useTranslations();
  const [asked, sendCode, sending] = useActionState<AuthState, FormData>(sendSettingsCodeAction, {});
  const [state, setPassword, pending] = useActionState<AuthState, FormData>(setPasswordAction, {});
  const describedBy = state.error ? "password-hint password-error" : "password-hint";
  // After the code is accepted the page says so and puts focus on the new password, not on the page.
  const newPassword = useRef<HTMLInputElement>(null);
  useEffect(() => { if (confirmed) newPassword.current?.focus(); }, [confirmed]);
  // A mismatch is about the second field; every other error is about the password itself.
  const wrongConfirm = state.error === "passwordMismatch";
  const wrongPassword = Boolean(state.error) && !wrongConfirm && state.error !== "verifyBeforeSaving";
  // The save button is disabled while saving, which drops keyboard focus to the page (and onto the skip link
  // with the next key). After an error, focus goes to the field the error is about, or to the message itself.
  const confirmField = useRef<HTMLInputElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!state.error) return;
    if (state.error === "passwordMismatch") confirmField.current?.focus();
    else if (state.error === "verifyBeforeSaving" || state.error === "passwordSaveFailed") message.current?.focus();
    else newPassword.current?.focus();
  }, [state]);
  if (!verified) {
    if (asked.step === "code" || awaitingCode) {
      return <CodeEntry verify={verifySettingsCodeAction} resend={sendSettingsCodeAction} initialWait={asked.waitSeconds ?? waitSeconds} level={3} />;
    }
    return (
      <form className={`stack ${styles.form}`} action={sendCode} aria-label={t("verifyForPassword")}>
        {state.error ? <p key={state.at} ref={message} tabIndex={-1} className="error" role="alert">{t(state.error, { length: SIGN_UP_PASSWORD_MIN_LENGTH })}</p> : null}
        <p className="muted">{t("verifyHelp")}</p>
        <button type="submit" disabled={sending}>{sending ? t("sending") : t("sendVerification")}</button>
      </form>
    );
  }
  return (
    <form className={`stack ${styles.form}`} action={setPassword} aria-label={t("setPassword")}>
      {confirmed ? <p className="ok" role="status">{t("emailConfirmed")}</p> : null}
      <label>
        {t("newPassword")}
        <input ref={newPassword} type="password" name="password" autoComplete="new-password"
          minLength={SIGN_UP_PASSWORD_MIN_LENGTH} aria-describedby={describedBy} required aria-invalid={wrongPassword || undefined} />
      </label>
      <p className={`muted ${styles.hint}`} id="password-hint">{t("passwordHint", { length: SIGN_UP_PASSWORD_MIN_LENGTH })}</p>
      <label>
        {t("confirmPassword")}
        <input ref={confirmField} type="password" name="confirm" autoComplete="new-password"
          minLength={SIGN_UP_PASSWORD_MIN_LENGTH} aria-describedby={state.error ? "password-error" : undefined} required
          aria-invalid={wrongConfirm || undefined} />
      </label>
      {state.error ? <p key={state.at} ref={message} tabIndex={-1} className="error" id="password-error" role="alert">{t(state.error, { length: SIGN_UP_PASSWORD_MIN_LENGTH })}</p> : null}
      <button type="submit" disabled={pending}>
        {pending ? t("saving") : enabled ? t("changePassword") : t("enablePassword")}
      </button>
    </form>
  );
}
