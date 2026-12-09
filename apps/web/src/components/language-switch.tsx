"use client";

import { startTransition, useRef, useState } from "react";
import { refreshLocale } from "@/app/actions/locale";
import { useLocale, useTranslations } from "@/lib/i18n/client";
import { DEFAULT_LOCALE, LOCALE_COOKIE, LOCALE_MAX_AGE, parseLocale, readLocaleCookie, SPANISH_LOCALE, type Locale } from "@/lib/i18n/locale";

const OPTIONS = [
  { locale: DEFAULT_LOCALE, label: "English", code: "EN", flag: "us" },
  { locale: SPANISH_LOCALE, label: "Español", code: "ES", flag: "cr" },
] as const;

function writePreference(locale: Locale, maxAge = LOCALE_MAX_AGE) {
  try {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  } catch {
    // Browsers may block cookie access even when navigator.cookieEnabled is true.
  }
}

export function LanguageSwitch() {
  const locale = useLocale();
  const t = useTranslations();
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  function select(next: Locale) {
    if (next === locale || active.current) return;
    if (!navigator.onLine || !navigator.cookieEnabled) {
      setFailed(true);
      return;
    }
    const previous = readLocaleCookie();
    writePreference(next);
    if (readLocaleCookie() !== next) {
      setFailed(true);
      return;
    }

    active.current = true;
    setPending(true);
    setFailed(false);
    startTransition(async () => {
      try {
        if (!await refreshLocale(next)) throw new Error("Language preference was not accepted");
      } catch {
        if (readLocaleCookie() === next) writePreference(parseLocale(previous), previous ? LOCALE_MAX_AGE : 0);
        setFailed(true);
      } finally {
        active.current = false;
        setPending(false);
      }
    });
  }

  return (
    <div className="language-switch">
      <div className="language-options" role="group" aria-label={t("language")}>
        {OPTIONS.map(({ locale: option, label, code, flag }) => (
          <button key={option} type="button" lang={option} aria-pressed={locale === option}
            aria-disabled={pending || undefined} onClick={() => select(option)}>
            {/* eslint-disable-next-line @next/next/no-img-element -- tiny first-party flag icon */}
            <img src={`/coastal/flag-${flag}.svg`} width="19" height="13" alt="" aria-hidden="true" />
            {/* The site navigation shows the short code on narrow widths; the full name stays the button's name. */}
            <span className="lname">{label}</span>
            <span className="lcode" aria-hidden="true">{code}</span>
          </button>
        ))}
      </div>
      {failed ? <p className="language-status" role="status">{t("languageFailed")}</p> : null}
    </div>
  );
}
