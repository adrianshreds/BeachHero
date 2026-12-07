// HERO-5: how long a check-in lasts, in whole hours, chosen per role. The same limits are enforced by the
// database (db/migrations/20261211090000_check_in_durations.sql), so a direct caller cannot pass the picker.
export type Activity = "surfing" | "filming";

export const ACTIVITIES: readonly Activity[] = ["surfing", "filming"];
export const CHECK_IN_MAX_HOURS: Readonly<Record<Activity, number>> = { surfing: 4, filming: 8 };
export const DEFAULT_CHECK_IN_HOURS = 2;

export const isActivity = (value: unknown): value is Activity => value === "surfing" || value === "filming";

/** Every choice for a role, 1 hour up to its maximum. */
export function hourChoices(activity: Activity) {
  return Array.from({ length: CHECK_IN_MAX_HOURS[activity] }, (_, index) => index + 1);
}

/** A picked duration kept across a role change when it is still allowed, otherwise the new role's maximum. */
export function hoursForActivity(activity: Activity, hours: number) {
  const max = CHECK_IN_MAX_HOURS[activity];
  return Number.isInteger(hours) && hours >= 1 ? Math.min(hours, max) : Math.min(DEFAULT_CHECK_IN_HOURS, max);
}

/** The submitted duration, or null unless it is a whole number of hours within the role's limit. */
export function parseCheckInHours(activity: Activity, value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9][0-9]?$/.test(value)) return null;
  const hours = Number(value);
  return hours <= CHECK_IN_MAX_HOURS[activity] ? hours : null;
}

/** Whole minutes left of `msLeft`, rounded up so a fresh check-in shows its full duration; 0 once it has run out. */
export function minutesLeft(msLeft: number) {
  return Number.isFinite(msLeft) && msLeft > 0 ? Math.ceil(msLeft / 60_000) : 0;
}

/** Shortest wait before asking the server again about a check-in this device thinks has run out. */
export const EXPIRY_RECHECK_MS = 5_000;

/**
 * How long to wait before asking the server whether the check-in has ended: just after the time left, or a few
 * seconds when the server already reported none left (its clock is a little ahead of the database's).
 */
export function expiryCheckDelay(msLeft: number) {
  if (!Number.isFinite(msLeft) || msLeft <= 0) return EXPIRY_RECHECK_MS;
  return Math.min(msLeft + 500, 2 ** 31 - 1);
}
