/**
 * Convert a beach-local wall clock (`YYYY-MM-DDTHH:mm`) to a UTC Date using an
 * IANA time zone (DST-aware). Does not use the server's local timezone.
 *
 * Nonexistent spring-forward times and ambiguous fall-back times are rejected.
 */

const WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export class BeachTimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BeachTimeError";
  }
}

function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const parts = dtf.formatToParts(instant);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = part.value;
    }
  }

  const hour = map.hour === "24" ? 0 : Number(map.hour);
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    hour,
    Number(map.minute),
    Number(map.second),
  );
  return asUtc - instant.getTime();
}

/** Format an instant as `YYYY-MM-DDTHH:mm` in the given IANA zone. */
export function formatWallInTimeZone(instant: Date, timeZone: string): string {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = dtf.formatToParts(instant);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = part.value;
    }
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}`;
}

function refineCandidate(
  wallAsUtcMs: number,
  seed: Date,
  timeZone: string,
): number {
  let ms = wallAsUtcMs - timeZoneOffsetMs(seed, timeZone);
  ms = wallAsUtcMs - timeZoneOffsetMs(new Date(ms), timeZone);
  return ms;
}

/**
 * Resolve a beach-local wall time to exactly one UTC instant.
 * Rejects DST gaps (nonexistent) and overlaps (ambiguous).
 */
export function zonedWallTimeToUtc(wall: string, timeZone: string): Date {
  const match = WALL_RE.exec(wall);
  if (!match) {
    throw new BeachTimeError(
      "Enter beach-local times as YYYY-MM-DDTHH:mm (from the date/time fields).",
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59
  ) {
    throw new BeachTimeError("That beach-local date/time is not valid.");
  }

  // Validate calendar date (e.g. reject Feb 30) via UTC Date round-trip of components.
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new BeachTimeError("That beach-local date/time is not valid.");
  }

  try {
    // Cheap zone validity check.
    formatWallInTimeZone(new Date(0), timeZone);
  } catch {
    throw new BeachTimeError("Unknown beach timezone.");
  }

  const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  const hourMs = 60 * 60 * 1000;
  const seeds = [
    new Date(wallAsUtcMs),
    new Date(wallAsUtcMs - 3 * hourMs),
    new Date(wallAsUtcMs + 3 * hourMs),
    new Date(wallAsUtcMs - 14 * hourMs),
    new Date(wallAsUtcMs + 14 * hourMs),
  ];

  const matches = new Set<number>();
  for (const seed of seeds) {
    const ms = refineCandidate(wallAsUtcMs, seed, timeZone);
    if (formatWallInTimeZone(new Date(ms), timeZone) === wall) {
      matches.add(ms);
    }
  }

  if (matches.size === 0) {
    throw new BeachTimeError(
      "That local time does not exist on this beach date (daylight saving gap). Choose a valid beach-local time.",
    );
  }

  if (matches.size > 1) {
    throw new BeachTimeError(
      "That local time is ambiguous on this beach date (daylight saving overlap). Choose a time outside the repeated hour.",
    );
  }

  return new Date([...matches][0]!);
}

export function formatDateInTimeZone(instant: Date, timeZone: string): string {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return dtf.format(instant);
}

/** Today's calendar date (`YYYY-MM-DD`) in the given beach IANA zone. */
export function todayInTimeZone(timeZone: string): string {
  return formatDateInTimeZone(new Date(), timeZone);
}

export type BeachLocalRange = {
  startUtc: Date;
  endUtc: Date;
};

export function beachLocalRangeToUtc(input: {
  approxStartLocal: string;
  approxEndLocal: string;
  localSurfDate: string;
  timeZone: string;
}): BeachLocalRange {
  const startUtc = zonedWallTimeToUtc(input.approxStartLocal, input.timeZone);
  const endUtc = zonedWallTimeToUtc(input.approxEndLocal, input.timeZone);

  if (!(endUtc > startUtc)) {
    throw new BeachTimeError("End time must be after start time.");
  }

  const startLocalDate = formatDateInTimeZone(startUtc, input.timeZone);
  if (startLocalDate !== input.localSurfDate) {
    throw new BeachTimeError(
      "Local surf date must match the beach-local start date.",
    );
  }

  return { startUtc, endUtc };
}

/** Add one calendar day to a `YYYY-MM-DD` string (UTC calendar arithmetic). */
export function addCalendarDay(isoDate: string, days = 1): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    throw new BeachTimeError("Enter the surf date as YYYY-MM-DD.");
  }
  const utc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]) + days,
  );
  return new Date(utc).toISOString().slice(0, 10);
}

/**
 * Build a beach-local start/end range from HTML date + time inputs.
 * If end is not after start on the same local date, treat end as the next
 * beach-local calendar day (overnight sessions).
 */
export function beachLocalDateAndTimesToUtc(input: {
  localSurfDate: string;
  startTime: string;
  endTime: string;
  timeZone: string;
}): BeachLocalRange {
  const startLocal = input.startTime.includes("T")
    ? input.startTime
    : `${input.localSurfDate}T${input.startTime}`;
  let endLocal = input.endTime.includes("T")
    ? input.endTime
    : `${input.localSurfDate}T${input.endTime}`;

  try {
    return beachLocalRangeToUtc({
      approxStartLocal: startLocal,
      approxEndLocal: endLocal,
      localSurfDate: input.localSurfDate,
      timeZone: input.timeZone,
    });
  } catch (error) {
    if (
      !(error instanceof BeachTimeError) ||
      error.message !== "End time must be after start time."
    ) {
      throw error;
    }
  }

  endLocal = `${addCalendarDay(input.localSurfDate, 1)}T${
    input.endTime.includes("T") ? input.endTime.slice(11, 16) : input.endTime
  }`;

  return beachLocalRangeToUtc({
    approxStartLocal: startLocal,
    approxEndLocal: endLocal,
    localSurfDate: input.localSurfDate,
    timeZone: input.timeZone,
  });
}
