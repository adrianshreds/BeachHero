export const DEFAULT_LOCALE = "en";
export const SPANISH_LOCALE = "es-CR";
export const LOCALE_COOKIE = "bh-locale";
export const LOCALE_MAX_AGE = 365 * 24 * 60 * 60;
export type Locale = typeof DEFAULT_LOCALE | typeof SPANISH_LOCALE;

export function isLocale(value: unknown): value is Locale {
  return value === DEFAULT_LOCALE || value === SPANISH_LOCALE;
}

export function parseLocale(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

// English keeps the product's existing number and date conventions.
export function intlLocale(locale: Locale) {
  return locale === SPANISH_LOCALE ? SPANISH_LOCALE : "en-US";
}
