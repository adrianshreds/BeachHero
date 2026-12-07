// How a published capture's expiry date is shown. The database decides the date (public.media.expires_at,
// the next Costa Rica midnight after publication + PUBLISHED_RETENTION_DAYS) and whether it has passed;
// this only turns it into the calendar day it is shown as: the last day the capture is available.
import { intlLocale, type Locale } from "../i18n/locale.ts";

export const EXPIRY_TIME_ZONE = "America/Costa_Rica";
const SOON_MS = 7 * 24 * 60 * 60 * 1000;

/** The last available instant: one millisecond before expires_at. Null for a missing or unreadable value. */
function lastInstant(expiresAt: string | null | undefined) {
  if (!expiresAt) return null;
  const time = Date.parse(expiresAt);
  return Number.isFinite(time) ? new Date(time - 1) : null;
}

/** The last available day in Costa Rica, as YYYY-MM-DD (for a <time dateTime>). */
export function expiryDay(expiresAt: string | null | undefined): string | null {
  const last = lastInstant(expiresAt);
  if (!last) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: EXPIRY_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(last);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The last available day in Costa Rica, written out in the reader's language. */
export function formatExpiryDate(expiresAt: string | null | undefined, locale: Locale): string | null {
  const last = lastInstant(expiresAt);
  if (!last) return null;
  return last.toLocaleDateString(intlLocale(locale), { timeZone: EXPIRY_TIME_ZONE, day: "numeric", month: "long", year: "numeric" });
}

/** Seven days or less left (an extra cue only; the date is always written out). */
export function expiresSoon(expiresAt: string | null | undefined, now: number = Date.now()): boolean {
  const last = lastInstant(expiresAt);
  return last !== null && last.getTime() - now <= SOON_MS;
}
