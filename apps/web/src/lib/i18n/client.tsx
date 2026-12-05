"use client";

import { createContext, startTransition, useContext, useEffect, type ReactNode } from "react";
import { refreshLocale } from "@/app/actions/locale";
import { DEFAULT_LOCALE, LOCALE_COOKIE, parseLocale, type Locale } from "./locale";
import { translations } from "./messages";

const LocaleContext = createContext<Locale>(DEFAULT_LOCALE);

export function readLocaleCookie() {
  try {
    return document.cookie.split("; ").find((cookie) => cookie.startsWith(`${LOCALE_COOKIE}=`))?.slice(LOCALE_COOKIE.length + 1);
  } catch {
    return undefined;
  }
}

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  useEffect(() => {
    // The browser can restore a whole document from an earlier visit.
    function restore(event: PageTransitionEvent) {
      if (!event.persisted || !navigator.onLine) return;
      const preferred = parseLocale(readLocaleCookie());
      if (preferred !== locale) startTransition(() => {
        void refreshLocale(preferred).catch(() => undefined);
      });
    }
    addEventListener("pageshow", restore);
    return () => removeEventListener("pageshow", restore);
  }, [locale]);
  return <LocaleContext value={locale}>{children}</LocaleContext>;
}

export function useLocale() {
  return useContext(LocaleContext);
}

export function useTranslations() {
  return translations(useLocale());
}
