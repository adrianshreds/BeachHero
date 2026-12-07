"use server";

import { cookies } from "next/headers";
import { isLocale, LOCALE_COOKIE, LOCALE_MAX_AGE } from "@/lib/i18n/locale";

// Respond with the refreshed server tree in the action itself. A rejected
// action can be caught without the document-navigation fallback of a GET refresh.
export async function refreshLocale(locale: unknown) {
  if (!isLocale(locale)) return false;
  const store = await cookies();
  if (store.get(LOCALE_COOKIE)?.value !== locale) return false;
  // Reassert the browser preference so Next invalidates its prefetched routes
  // and returns the new layout and page together.
  store.set(LOCALE_COOKIE, locale, {
    path: "/", sameSite: "lax", maxAge: LOCALE_MAX_AGE, secure: process.env.APP_ORIGIN?.startsWith("https:"),
  });
  return true;
}
