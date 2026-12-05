"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState } from "react";
import { sendSettingsLinkAction, setPasswordAction, type AuthState } from "@/app/actions/auth";
import { SIGN_UP_PASSWORD_MIN_LENGTH } from "@/lib/auth-password";
import styles from "../auth-forms.module.css";

export function PasswordForm({ enabled, verified }: { enabled: boolean; verified: boolean }) {
  const t = useTranslations();
  const [link, sendLink, sending] = useActionState<AuthState, FormData>(sendSettingsLinkAction, {});
  const [state, setPassword, pending] = useActionState<AuthState, FormData>(setPasswordAction, {});
  const describedBy = state.error ? "password-hint password-error" : "password-hint";
  if (!verified) {
    return (
      <form className={`stack ${styles.form}`} action={sendLink} aria-label={t("verifyForPassword")}>
        <p className="muted">{t("verifyHelp")}</p>
        {link.info ? <p className="notice" role="status">{t(link.info)}</p> : null}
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
