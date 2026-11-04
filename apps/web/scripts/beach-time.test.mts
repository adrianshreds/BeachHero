import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BeachTimeError,
  beachLocalRangeToUtc,
  formatDateInTimeZone,
  formatWallInTimeZone,
  zonedWallTimeToUtc,
} from "../src/lib/auth/beach-time.ts";

describe("beach-local time conversion", () => {
  it("converts Costa Rica wall time to UTC (no DST, UTC-6)", () => {
    const utc = zonedWallTimeToUtc(
      "2026-03-15T08:00",
      "America/Costa_Rica",
    );
    assert.equal(utc.toISOString(), "2026-03-15T14:00:00.000Z");
    assert.equal(
      formatWallInTimeZone(utc, "America/Costa_Rica"),
      "2026-03-15T08:00",
    );
  });

  it("converts Costa Rica 2026-11-04 06:30 local to 12:30Z", () => {
    const utc = zonedWallTimeToUtc(
      "2026-11-04T06:30",
      "America/Costa_Rica",
    );
    assert.equal(utc.toISOString(), "2026-11-04T12:30:00.000Z");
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

  it("accepts valid times around Pacific spring-forward", () => {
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

  it("rejects nonexistent Pacific spring-forward local times", () => {
    assert.throws(
      () => zonedWallTimeToUtc("2026-03-08T02:30", "America/Los_Angeles"),
      (error: unknown) =>
        error instanceof BeachTimeError &&
        /does not exist|daylight saving gap/i.test(error.message),
    );
  });

  it("rejects ambiguous Pacific fall-back local times", () => {
    assert.throws(
      () => zonedWallTimeToUtc("2026-11-01T01:30", "America/Los_Angeles"),
      (error: unknown) =>
        error instanceof BeachTimeError &&
        /ambiguous|daylight saving overlap/i.test(error.message),
    );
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
