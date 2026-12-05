"use client";

import { useTranslations } from "@/lib/i18n/client";
import { useActionState } from "react";
import { sendLegacyLinkAction, type AuthState } from "@/app/actions/auth";

export function VerifyLegacyForm() {
  const t = useTranslations();
  const [state, action, pending] = useActionState<AuthState, FormData>(sendLegacyLinkAction, {});
  return (
    <form className="stack" action={action} aria-label={t("confirmExisting")}>
      {state.info ? <p className="notice" role="status">{t(state.info)}</p> : null}
      <button disabled={pending}>{pending ? t("sending") : t("sendAccountConfirmation")}</button>
    </form>
  );
}
