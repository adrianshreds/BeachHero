"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState } from "react";
import { emailLinkAction, passwordSignInAction, type AuthState } from "@/app/actions/auth";
import styles from "../auth-forms.module.css";

export function LoginForms({ next }: { next: string }) {
  const t = useTranslations();
  const [link, sendLink, sending] = useActionState<AuthState, FormData>(emailLinkAction, {});
  const [signIn, signInWithPassword, signingIn] = useActionState<AuthState, FormData>(passwordSignInAction, {});
  return (
    <>
      <form className={`stack ${styles.form}`} action={sendLink} aria-label={t("emailSignIn")}>
        <input type="hidden" name="next" value={next} />
        <label>
          {t("email")}
          <input type="email" name="email" autoComplete="email" maxLength={254} required />
        </label>
        <label>
          <input type="checkbox" name="linkExisting" value="yes" /> {t("linkMyAccount")}
        </label>
        {link.error ? <p className="error" role="alert">{t(link.error)}</p> : null}
        {link.info ? <p className="notice" role="status">{t(link.info)}</p> : null}
        <button type="submit" disabled={sending}>{sending ? t("sending") : t("sendLink")}</button>
      </form>

      <details className={styles.passwordOption}>
        <summary>{t("usePassword")}</summary>
        <p className="muted">{t("passwordHelp")}</p>
        <form className={`stack ${styles.form}`} action={signInWithPassword} aria-label={t("passwordSignIn")}>
          <input type="hidden" name="next" value={next} />
          <label>
            {t("email")}
            <input type="email" name="email" autoComplete="email" maxLength={254} required />
          </label>
          <label>
            {t("password")}
            <input type="password" name="password" autoComplete="current-password" required />
          </label>
          {signIn.error ? <p className="error" role="alert">{t(signIn.error)}</p> : null}
          <button type="submit" className="secondary" disabled={signingIn}>
            {signingIn ? t("signingIn") : t("signIn")}
          </button>
        </form>
      </details>
    </>
  );
}
