// Clip activity on a public profile: the last 30 Costa Rica publication days, today included.
// The database sends one entry per day that has clips; this module checks it and lays out the calendar.
// Each day lists at most ACTIVITY_PAGE_SIZE playable clips; a day with more is paged with a cursor
// (the last listed clip's publication time and id), so every playable clip stays reachable.

export const ACTIVITY_DAYS = 30;
export const ACTIVITY_LEVELS = 4;
export const ACTIVITY_PAGE_SIZE = 20;

export type ActivityClip = { id: string; beach: string; caption: string | null; captured_on: string; published_at: string };
/**
 * clips: counted that day. playable: those the public can open now (the rest are "no longer available").
 * available: this page of playable clips, newest first. more: playable clips remain after this page.
 * after: this page starts after a cursor (not the day's newest).
 */
export type ActivityDay = {
  day: string; clips: number; playable: number; available: ActivityClip[]; more: boolean; after: boolean;
};
export type Activity = { today: string; first: string; days: ActivityDay[] };
export type ActivityCell = ActivityDay & { level: number; weekday: number };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLICATION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

export function addDays(day: string, count: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** Monday is 0 and Sunday is 6. */
export function weekday(day: string) {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

function parseClip(value: unknown): ActivityClip | null {
  if (!value || typeof value !== "object") return null;
  const { id, beach, caption, captured_on, published_at } = value as Record<string, unknown>;
  if (typeof id !== "string" || !UUID.test(id) || typeof beach !== "string" || !isDay(captured_on)) return null;
  if (!isPublicationTime(published_at)) return null;
  return { id, beach, caption: typeof caption === "string" && caption.trim() ? caption : null, captured_on, published_at };
}

function isPublicationTime(value: unknown): value is string {
  return typeof value === "string" && value.length <= 40 && PUBLICATION_TIME.test(value) && Number.isFinite(Date.parse(value));
}

const emptyDay = (day: string): ActivityDay => ({ day, clips: 0, playable: 0, available: [], more: false, after: false });

/** The selected day and page from the profile URL (?day=…&clips=<published_at>|<id>), or null when malformed. */
export function parseActivityCursor(day: unknown, clips: unknown) {
  if (!isDay(day)) return null;
  if (clips === undefined) return { day, before: null };
  if (typeof clips !== "string" || clips.length > 100) return null;
  const [time, id, ...extra] = clips.split("|");
  if (extra.length || !isPublicationTime(time) || !id || !UUID.test(id)) return null;
  return { day, before: { time, id } };
}

/** The profile URL for one activity day, optionally after a clip, keeping the page's other parameters. */
export function activityDayHref(base: string, day: string, after?: ActivityClip) {
  const url = new URL(base, "https://profile.invalid");
  url.searchParams.set("day", day);
  if (after) url.searchParams.set("clips", `${after.published_at}|${after.id}`);
  else url.searchParams.delete("clips");
  return `${url.pathname}${url.search}#clip-activity-heading`;
}

/** Checks the database answer. Anything malformed or outside the window is left out, never guessed. */
export function parseActivity(today: unknown, raw: unknown): Activity | null {
  if (!isDay(today)) return null;
  const first = addDays(today, 1 - ACTIVITY_DAYS);
  const days = new Map<string, ActivityDay>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (!entry || typeof entry !== "object") continue;
    const { day, clips, playable, available, more, after } = entry as Record<string, unknown>;
    if (!isDay(day) || day < first || day > today || days.has(day)) continue;
    if (typeof clips !== "number" || !Number.isInteger(clips) || clips < 1) continue;
    // Playable defaults to "all of them": a day is never called unavailable on a guess.
    const open = typeof playable === "number" && Number.isInteger(playable) && playable >= 0 && playable <= clips ? playable : clips;
    const links = (Array.isArray(available) ? available : []).map(parseClip)
      .filter((clip): clip is ActivityClip => clip !== null).slice(0, Math.min(open, ACTIVITY_PAGE_SIZE));
    days.set(day, { day, clips, playable: open, available: links, more: more === true && links.length > 0, after: after === true });
  }
  return { today, first, days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)) };
}

export function activityTotal(activity: Activity) {
  return activity.days.reduce((total, day) => total + day.clips, 0);
}

/** The most recent day with clips, or null when the window is empty. */
export function defaultActivityDay(activity: Activity) {
  return activity.days.at(-1)?.day ?? null;
}

export function activityLevel(clips: number, busiest: number) {
  if (clips <= 0 || busiest <= 0) return 0;
  return Math.min(ACTIVITY_LEVELS, Math.max(1, Math.ceil((clips / busiest) * ACTIVITY_LEVELS)));
}

/**
 * Weeks as columns, Monday on top and Sunday at the bottom. Days before the window
 * in the first week, and after today in the last, are null.
 */
export function activityWeeks(activity: Activity): (ActivityCell | null)[][] {
  const byDay = new Map(activity.days.map((day) => [day.day, day]));
  const busiest = Math.max(0, ...activity.days.map((day) => day.clips));
  const weeks: (ActivityCell | null)[][] = [];
  let day = addDays(activity.first, -weekday(activity.first));
  while (day <= activity.today) {
    const week: (ActivityCell | null)[] = [];
    for (let index = 0; index < 7; index += 1, day = addDays(day, 1)) {
      if (day < activity.first || day > activity.today) { week.push(null); continue; }
      const entry = byDay.get(day) ?? emptyDay(day);
      week.push({ ...entry, level: activityLevel(entry.clips, busiest), weekday: index });
    }
    weeks.push(week);
  }
  return weeks;
}

export function activityDays(activity: Activity): ActivityDay[] {
  const byDay = new Map(activity.days.map((day) => [day.day, day]));
  return Array.from({ length: ACTIVITY_DAYS }, (_, index) => {
    const day = addDays(activity.first, index);
    return byDay.get(day) ?? emptyDay(day);
  });
}

/** Arrow keys move a day up or down and a week left or right; Home and End jump to the window's ends. */
export function moveActivityDay(activity: Activity, day: string, key: string) {
  const step = ({ ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 } as Record<string, number>)[key];
  if (key === "Home") return activity.first;
  if (key === "End") return activity.today;
  if (step === undefined) return null;
  const next = addDays(day, step);
  return next < activity.first || next > activity.today ? day : next;
}
