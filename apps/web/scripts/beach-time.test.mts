import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  beachLocalRangeToUtc,
  formatDateInTimeZone,
  zonedWallTimeToUtc,
} from "../src/lib/auth/beach-time.ts";

describe("beach-local time conversion", () => {
  it("converts Costa Rica wall time to UTC (no DST, UTC-6)", () => {
    const utc = zonedWallTimeToUtc(
      "2026-03-15T08:00",
      "America/Costa_Rica",
    );
    assert.equal(utc.toISOString(), "2026-03-15T14:00:00.000Z");
  });

  it("differs from treating the same wall clock as UTC", () => {
    const costa = zonedWallTimeToUtc(
      "2026-03-15T08:00",
      "America/Costa_Rica",
    );
    const asUtcLiteral = new Date("2026-03-15T08:00:00.000Z");
    assert.notEqual(costa.toISOString(), asUtcLiteral.toISOString());
    assert.equal(
      costa.getTime() - asUtcLiteral.getTime(),
      6 * 60 * 60 * 1000,
    );
  });

  it("handles US Pacific DST spring forward correctly", () => {
    // 2026-03-08 02:00 local does not exist; 01:30 PST = 09:30Z, 03:30 PDT = 10:30Z
    const before = zonedWallTimeToUtc(
      "2026-03-08T01:30",
      "America/Los_Angeles",
    );
    const after = zonedWallTimeToUtc(
      "2026-03-08T03:30",
      "America/Los_Angeles",
    );
    assert.equal(before.toISOString(), "2026-03-08T09:30:00.000Z");
    assert.equal(after.toISOString(), "2026-03-08T10:30:00.000Z");
  });

  it("validates local_surf_date against beach-local start date", () => {
    const range = beachLocalRangeToUtc({
      approxStartLocal: "2026-07-04T07:00",
      approxEndLocal: "2026-07-04T09:00",
      localSurfDate: "2026-07-04",
      timeZone: "America/Costa_Rica",
    });
    assert.equal(range.startUtc.toISOString(), "2026-07-04T13:00:00.000Z");
    assert.equal(
      formatDateInTimeZone(range.startUtc, "America/Costa_Rica"),
      "2026-07-04",
    );

    assert.throws(() =>
      beachLocalRangeToUtc({
        approxStartLocal: "2026-07-04T07:00",
        approxEndLocal: "2026-07-04T09:00",
        localSurfDate: "2026-07-05",
        timeZone: "America/Costa_Rica",
      }),
    );
  });
});
