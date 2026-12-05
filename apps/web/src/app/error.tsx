"use client";

import { useTranslations } from "@/lib/i18n/client";

export default function PageError({ retry }: { retry: () => void }) {
  const t = useTranslations();
  return (
    <section className="panel account-sheet" aria-labelledby="error-heading">
      <div className="workspace-heading">
        <h1 id="error-heading">{t("unexpectedError")}</h1>
        <p>{t("unexpectedErrorHelp")}</p>
      </div>
      <button type="button" onClick={retry}>{t("tryAgain")}</button>
    </section>
  );
}
