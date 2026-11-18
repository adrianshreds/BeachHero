/**
 * HERO-45 capture facts: beach + beach-local capture date are required; the
 * exact capture time is optional. An omitted time is stored as NULL
 * (`capture_taken_at`) — never midnight, "now", or upload time.
 *
 * Pure module (no server/client imports) so server actions, client forms and
 * offline tests share one definition.
 */

/**
 * The beach-local conversion functions from `@/lib/auth/beach-time`, passed in
 * so this module stays a dependency-free leaf (runnable under node tests).
 */
export type BeachTimeFns = {
  zonedWallTimeToUtc: (wall: string, timeZone: string) => Date;
  formatDateInTimeZone: (instant: Date, timeZone: string) => string;
  formatWallInTimeZone: (instant: Date, timeZone: string) => string;
  BeachTimeError: new (message: string) => Error;
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/;
const LEGACY_WALL_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;

export type CaptureFactsResult =
  | { ok: true; captureLocalDate: string; captureTakenAt: string | null }
  | { ok: false; message: string };

export type CaptureDropWindow = {
  captureLocalDate: string;
  captureStartAt: string;
  captureEndAt: string;
};

function isCalendarDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(y, m - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d
  );
}

/**
 * Only omitted (undefined), null or a blank string mean "absent". Any other
 * non-string value (number, boolean, object, array) is invalid — returned as
 * null so callers reject it instead of silently treating it as unknown.
 */
function normalize(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value.trim() : null;
}

/**
 * Normalise a time field to `HH:mm`, or "" for unknown. Returns null when the
 * value is present but invalid. A legacy `YYYY-MM-DDTHH:mm` value is accepted
 * only when its date equals the capture date.
 */
function normalizeTime(raw: string, captureLocalDate: string): string | null {
  if (raw === "") return "";
  const legacy = LEGACY_WALL_RE.exec(raw);
  if (legacy) {
    if (legacy[1] !== captureLocalDate) return null;
    raw = legacy[2]!;
  }
  const match = TIME_RE.exec(raw);
  return match ? `${match[1]}:${match[2]}` : null;
}

const DATE_REQUIRED = "Enter the beach-local capture date (YYYY-MM-DD).";
const TIME_INVALID =
  "Capture time must be a beach-local HH:mm time, or leave it blank if unknown.";

/** Client-side shape check (no timezone): date required, time optional. */
export function checkCaptureFactsShape(input: {
  captureLocalDate: unknown;
  captureTakenLocal: unknown;
}): string | null {
  const date = normalize(input.captureLocalDate);
  if (date === null || !isCalendarDate(date)) return DATE_REQUIRED;
  const rawTime = normalize(input.captureTakenLocal);
  if (rawTime === null || normalizeTime(rawTime, date) === null) {
    return TIME_INVALID;
  }
  return null;
}

/**
 * Authoritative parse used by the server action. When `drop` is given the
 * capture date must equal the drop date, and a known time must fall inside
 * the drop window [start, end). Unknown time is allowed on the drop date.
 */
export function parseCaptureFacts(input: {
  captureLocalDate: unknown;
  captureTakenLocal: unknown;
  timeZone: string;
  drop?: CaptureDropWindow | null;
  beachTime: BeachTimeFns;
}): CaptureFactsResult {
  const { zonedWallTimeToUtc, formatDateInTimeZone, BeachTimeError } =
    input.beachTime;
  const date = normalize(input.captureLocalDate);
  if (date === null || !isCalendarDate(date)) {
    return { ok: false, message: DATE_REQUIRED };
  }

  const rawTime = normalize(input.captureTakenLocal);
  const time = rawTime === null ? null : normalizeTime(rawTime, date);
  if (time === null) return { ok: false, message: TIME_INVALID };

  if (input.drop && input.drop.captureLocalDate !== date) {
    return {
      ok: false,
      message: "Capture date must match the Surf Drop capture date.",
    };
  }

  if (time === "") {
    return { ok: true, captureLocalDate: date, captureTakenAt: null };
  }

  let instant: Date;
  try {
    instant = zonedWallTimeToUtc(`${date}T${time}`, input.timeZone);
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof BeachTimeError
          ? error.message
          : "Invalid beach-local capture time.",
    };
  }
  // Defensive: a resolved instant must stay on the beach-local capture date.
  if (formatDateInTimeZone(instant, input.timeZone) !== date) {
    return {
      ok: false,
      message: "Capture date must match the beach-local capture time.",
    };
  }

  if (input.drop) {
    const start = Date.parse(input.drop.captureStartAt);
    const end = Date.parse(input.drop.captureEndAt);
    const at = instant.getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || at < start || at >= end) {
      return {
        ok: false,
        message:
          "Capture time must fall inside the Surf Drop capture window, or leave it blank if unknown.",
      };
    }
  }

  return { ok: true, captureLocalDate: date, captureTakenAt: instant.toISOString() };
}

export type BulkCaptureFacts = Readonly<{
  captureLocalDate: string;
  captureTakenLocal: string;
}>;

/**
 * Snapshot capture facts once per bulk run so every job in the batch carries
 * identical date/time (time "" = unknown for all files).
 */
export function buildBulkCaptureFacts(input: {
  captureLocalDate: unknown;
  captureTakenLocal: unknown;
}):
  | { ok: true; facts: BulkCaptureFacts }
  | { ok: false; message: string } {
  const problem = checkCaptureFactsShape(input);
  if (problem) return { ok: false, message: problem };
  // Shape already validated above, so both normalise to strings here.
  const date = normalize(input.captureLocalDate) ?? "";
  const time = normalizeTime(normalize(input.captureTakenLocal) ?? "", date) ?? "";
  return {
    ok: true,
    facts: Object.freeze({ captureLocalDate: date, captureTakenLocal: time }),
  };
}

/** Display helper: never invents a time for unknown captures. */
export function formatCaptureTime(
  captureTakenAt: string | null | undefined,
  timeZone: string,
  formatWallInTimeZone: BeachTimeFns["formatWallInTimeZone"],
): string {
  if (!captureTakenAt) return "time not recorded";
  const instant = new Date(captureTakenAt);
  if (Number.isNaN(instant.getTime())) return "time not recorded";
  try {
    return `${formatWallInTimeZone(instant, timeZone).slice(11)} beach local`;
  } catch {
    return "time not recorded";
  }
}

/**
 * Beach-local calendar date (YYYY-MM-DD) at `now`, or "" when the beach zone is
 * missing or not a recognized IANA zone (Intl throws RangeError for those). An
 * unrecognized zone is treated exactly like a missing one; a zone is never
 * guessed.
 */
export function beachLocalToday(
  timeZone: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!timeZone) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch (error) {
    if (error instanceof RangeError) return "";
    throw error;
  }
}

/**
 * Capture-date field default. `explicit` dates (typed by the person, or given
 * by a Surf Drop or saved record) are kept; an unedited default follows the
 * currently selected beach's local today.
 */
export type CaptureDateDefault = Readonly<{ value: string; explicit: boolean }>;

export function initialCaptureDate(
  explicitDate: string | null | undefined,
  timeZone: string | null | undefined,
  now: Date = new Date(),
): CaptureDateDefault {
  return explicitDate
    ? { value: explicitDate, explicit: true }
    : { value: beachLocalToday(timeZone, now), explicit: false };
}

export function captureDateForBeach(
  current: CaptureDateDefault,
  timeZone: string | null | undefined,
  now: Date = new Date(),
): CaptureDateDefault {
  if (current.explicit) return current;
  // A missing or unrecognized zone keeps the current value instead of blanking it.
  const today = beachLocalToday(timeZone, now);
  return today ? { value: today, explicit: false } : current;
}

export function captureDateEdited(value: string): CaptureDateDefault {
  return { value, explicit: true };
}
