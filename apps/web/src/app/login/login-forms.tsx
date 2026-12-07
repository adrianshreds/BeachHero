"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState, useEffect, useRef } from "react";
import { emailLinkAction, passwordSignInAction, type AuthState } from "@/app/actions/auth";
import styles from "../auth-forms.module.css";

export function LoginForms({ next }: { next: string }) {
  const t = useTranslations();
  const [link, sendLink, sending] = useActionState<AuthState, FormData>(emailLinkAction, {});
  const [signIn, signInWithPassword, signingIn] = useActionState<AuthState, FormData>(passwordSignInAction, {});
  // The send button is disabled while the link is on its way, which drops keyboard focus to the page.
  // When the answer arrives, focus goes to it so a keyboard or screen reader user lands on what happened.
  const answer = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (link.info || link.error) answer.current?.focus(); }, [link]);
  return (
    <>
      <form className={`stack ${styles.form}`} action={sendLink} aria-label={t("emailSignIn")}>
        <input type="hidden" name="next" value={next} />
        <label>
          {t("email")}
          <input type="email" name="email" autoComplete="email" maxLength={254} required />
        </label>
        {link.error ? <p className="error" role="alert" ref={answer} tabIndex={-1}>{t(link.error)}</p> : null}
        {link.info ? <p className="notice" role="status" ref={answer} tabIndex={-1}>{t(link.info)}</p> : null}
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
