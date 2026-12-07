"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState } from "react";
import { sendSettingsCodeAction, setPasswordAction, verifySettingsCodeAction, type AuthState } from "@/app/actions/auth";
import { CodeEntry } from "../code-entry";
import { SIGN_UP_PASSWORD_MIN_LENGTH } from "@/lib/auth-password";
import styles from "../auth-forms.module.css";

export function PasswordForm({ enabled, verified, awaitingCode, waitSeconds }: {
  enabled: boolean; verified: boolean; awaitingCode: boolean; waitSeconds: number;
}) {
  const t = useTranslations();
  const [asked, sendCode, sending] = useActionState<AuthState, FormData>(sendSettingsCodeAction, {});
  const [state, setPassword, pending] = useActionState<AuthState, FormData>(setPasswordAction, {});
  const describedBy = state.error ? "password-hint password-error" : "password-hint";
  if (!verified) {
    if (asked.step === "code" || awaitingCode) {
      return <CodeEntry verify={verifySettingsCodeAction} resend={sendSettingsCodeAction} initialWait={asked.waitSeconds ?? waitSeconds} level={3} />;
    }
    return (
      <form className={`stack ${styles.form}`} action={sendCode} aria-label={t("verifyForPassword")}>
        <p className="muted">{t("verifyHelp")}</p>
        <button type="submit" disabled={sending}>{sending ? t("sending") : t("sendVerification")}</button>
      </form>
    );
  }
  return (
    <form className={`stack ${styles.form}`} action={setPassword} aria-label={t("setPassword")}>
      <label>
        {t("newPassword")}
        <input type="password" name="password" autoComplete="new-password"
          minLength={SIGN_UP_PASSWORD_MIN_LENGTH} aria-describedby={describedBy} required />
      </label>
      <p className={`muted ${styles.hint}`} id="password-hint">{t("passwordHint", { length: SIGN_UP_PASSWORD_MIN_LENGTH })}</p>
      <label>
        {t("confirmPassword")}
        <input type="password" name="confirm" autoComplete="new-password"
          minLength={SIGN_UP_PASSWORD_MIN_LENGTH} aria-describedby={state.error ? "password-error" : undefined} required />
      </label>
      {state.error ? <p className="error" id="password-error" role="alert">{t(state.error, { length: SIGN_UP_PASSWORD_MIN_LENGTH })}</p> : null}
      <button type="submit" disabled={pending}>
        {pending ? t("saving") : enabled ? t("changePassword") : t("enablePassword")}
      </button>
    </form>
  );
}
