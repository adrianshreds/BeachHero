"use client";

import { useSyncExternalStore } from "react";
import { DEFAULT_LOCALE, parseLocale, readLocaleCookie, SPANISH_LOCALE, type Locale } from "@/lib/i18n/locale";
import { translations } from "@/lib/i18n/messages";

const subscribe = () => () => undefined;

function ErrorMessage({ locale }: { locale: Locale }) {
  const t = translations(locale);
  const heading = `error-${locale}`;
  return (
    <section lang={locale} aria-labelledby={heading}>
      <h1 id={heading}>{t("unexpectedError")}</h1>
      <p>{t("unexpectedErrorHelp")}</p>
      {/* A fresh document request also works when the client router has failed. */}
      <a href="">{t("tryAgain")}</a>
    </section>
  );
}

export default function GlobalError() {
  // The layout is unavailable. Offer both languages until we can read the preference.
  const locale = useSyncExternalStore(subscribe, () => parseLocale(readLocaleCookie()), () => null);
  const lang = locale ?? DEFAULT_LOCALE;
  return (
    <html lang={lang}>
      <body>
        <title>{`${translations(lang)("unexpectedError")} · BeachHero`}</title>
        <main>
          <ErrorMessage locale={lang} />
          {!locale ? <ErrorMessage locale={SPANISH_LOCALE} /> : null}
        </main>
      </body>
    </html>
  );
}
