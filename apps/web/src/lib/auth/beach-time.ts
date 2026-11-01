/**
 * Convert a beach-local wall clock (`YYYY-MM-DDTHH:mm`) to a UTC Date using an
 * IANA time zone (DST-aware). Does not use the server's local timezone.
 */

const WALL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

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

export function zonedWallTimeToUtc(wall: string, timeZone: string): Date {
  const match = WALL_RE.exec(wall);
  if (!match) {
    throw new Error("Expected beach-local time as YYYY-MM-DDTHH:mm");
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);

  // Treat the wall components as if they were UTC, then subtract the zone offset.
  let utcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  let offset = timeZoneOffsetMs(new Date(utcMs), timeZone);
  utcMs = Date.UTC(year, month - 1, day, hour, minute, 0) - offset;

  // Second pass handles DST transition edges.
  offset = timeZoneOffsetMs(new Date(utcMs), timeZone);
  utcMs = Date.UTC(year, month - 1, day, hour, minute, 0) - offset;

  return new Date(utcMs);
}

export function formatDateInTimeZone(instant: Date, timeZone: string): string {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // en-CA yields YYYY-MM-DD
  return dtf.format(instant);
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
    throw new Error("End time must be after start time");
  }

  const startLocalDate = formatDateInTimeZone(startUtc, input.timeZone);
  if (startLocalDate !== input.localSurfDate) {
    throw new Error(
      "Local surf date must match the beach-local start date",
    );
  }

  return { startUtc, endUtc };
}
