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

// HERO-66: Costa Ballena pilot beaches (carried forward from PR #27).
// Synthetic capture dates only. Costa Rica is UTC-6 all year, so beach-local
// midnight is 06:00Z; Rincon (America/Los_Angeles, PST after 2026-11-01) is the
// non-pilot control whose midnight is 08:00Z.
describe("Costa Ballena pilot beaches: beach-local capture dates", async () => {
  const { readFileSync } = await import("node:fs");
  const { getAllBeaches, getBeachBySlug } = await import("../src/data/beaches.ts");
  const { parseCaptureFacts } = await import("../src/lib/media/capture-time.ts");
  const beachTime = await import("../src/lib/auth/beach-time.ts");
  const PILOT = ["playa-hermosa-osa", "playa-chaman", "dominical"] as const;
  const CR = "America/Costa_Rica";
  const LA = "America/Los_Angeles";
  const fns = {
    zonedWallTimeToUtc: beachTime.zonedWallTimeToUtc,
    formatDateInTimeZone: beachTime.formatDateInTimeZone,
    formatWallInTimeZone: beachTime.formatWallInTimeZone,
    BeachTimeError: beachTime.BeachTimeError,
  };
  const capture = (date: string, time: string, timeZone: string) =>
    parseCaptureFacts({ captureLocalDate: date, captureTakenLocal: time, timeZone, beachTime: fns });

  it("lists the three pilot beaches in America/Costa_Rica and keeps other zones", () => {
    for (const slug of PILOT) {
      const beach = getBeachBySlug(slug);
      assert.ok(beach, `missing pilot beach ${slug}`);
      assert.equal(beach.timezone, CR);
      assert.equal(beach.country, "Costa Rica");
      assert.equal(beach.status, "active");
    }
    for (const slug of ["rincon", "trestles", "malibu", "huntington-beach", "steamer-lane", "ocean-beach-sf"]) {
      assert.equal(getBeachBySlug(slug)?.timezone, LA, slug);
    }
    for (const beach of getAllBeaches()) {
      assert.doesNotThrow(() => new Intl.DateTimeFormat("en-CA", { timeZone: beach.timezone }), beach.slug);
    }
  });

  it("static directory matches the data-only, idempotent migration", () => {
    const sql = readFileSync(
      new URL("../../../supabase/migrations/20261118100000_costa_ballena_pilot_beaches.sql", import.meta.url),
      "utf8",
    );
    assert.match(sql, /on conflict \(slug\) do nothing;\s*$/);
    assert.doesNotMatch(sql, /\b(update|delete|alter|drop|create|grant|revoke)\b/i);
    const rows = [...sql.matchAll(/'(22222222-2222-4222-8222-2222222222\d\d)',\s*'([a-z-]+)',\s*'[^']+',\s*'[^']+',\s*'Costa Rica',\s*'([^']+)'/g)];
    assert.deepEqual(rows.map((r) => r[2]), [...PILOT]);
    for (const row of rows) assert.equal(row[3], CR, row[2]);
    assert.equal(new Set(rows.map((r) => r[1])).size, 3);
  });

  it("puts 23:59 local before midnight on the previous capture date (pilot)", () => {
    assert.deepEqual(capture("2026-11-03", "23:59", CR), {
      ok: true, captureLocalDate: "2026-11-03", captureTakenAt: "2026-11-04T05:59:00.000Z",
    });
  });

  it("puts 00:00 local at midnight on the new capture date (pilot)", () => {
    assert.deepEqual(capture("2026-11-04", "00:00", CR), {
      ok: true, captureLocalDate: "2026-11-04", captureTakenAt: "2026-11-04T06:00:00.000Z",
    });
    assert.deepEqual(capture("2026-11-04", "23:59", CR), {
      ok: true, captureLocalDate: "2026-11-04", captureTakenAt: "2026-11-05T05:59:00.000Z",
    });
  });

  it("derives the capture date from the beach zone, not UTC, at the 06:00Z boundary", () => {
    assert.equal(beachTime.formatDateInTimeZone(new Date("2026-11-04T05:59:59.999Z"), CR), "2026-11-03");
    assert.equal(beachTime.formatDateInTimeZone(new Date("2026-11-04T06:00:00.000Z"), CR), "2026-11-04");
    // Same instants at the non-pilot control both stay on 2026-11-03 in Rincon.
    assert.equal(beachTime.formatDateInTimeZone(new Date("2026-11-04T05:59:59.999Z"), LA), "2026-11-03");
    assert.equal(beachTime.formatDateInTimeZone(new Date("2026-11-04T06:00:00.000Z"), LA), "2026-11-03");
  });

  it("non-pilot control keeps Pacific midnight (08:00Z in November)", () => {
    assert.deepEqual(capture("2026-11-04", "00:00", LA), {
      ok: true, captureLocalDate: "2026-11-04", captureTakenAt: "2026-11-04T08:00:00.000Z",
    });
    assert.deepEqual(capture("2026-11-03", "23:59", LA), {
      ok: true, captureLocalDate: "2026-11-03", captureTakenAt: "2026-11-04T07:59:00.000Z",
    });
  });

  it("no hard-coded America/Los_Angeles fallback remains in app source", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = new URL("../src", import.meta.url).pathname;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else if (/\.(ts|tsx)$/.test(name) && !file.endsWith("/data/beaches.ts")
          && readFileSync(file, "utf8").includes("America/Los_Angeles")) offenders.push(file.slice(root.length));
      }
    };
    walk(root);
    assert.deepEqual(offenders, []);
  });
});
