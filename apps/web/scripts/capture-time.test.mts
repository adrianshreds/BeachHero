import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  buildBulkCaptureFacts,
  checkCaptureFactsShape,
  formatCaptureTime,
  parseCaptureFacts,
} from "../src/lib/media/capture-time.ts";
import * as realBeachTime from "../src/lib/auth/beach-time.ts";

// Real production conversion functions, not stubs.
const beachTime = realBeachTime;

const LA = "America/Los_Angeles";

describe("parseCaptureFacts: optional exact time (HERO-45)", () => {
  it("omitted time stays unknown (null), never midnight/now/upload time", () => {
    for (const time of ["", "   ", undefined, null]) {
      const result = parseCaptureFacts({
        captureLocalDate: "2026-07-04",
        captureTakenLocal: time,
        timeZone: LA,
        beachTime,
      });
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.captureLocalDate, "2026-07-04");
      assert.equal(result.captureTakenAt, null);
    }
  });

  it("real time converts beach-local wall time to the UTC instant", () => {
    const result = parseCaptureFacts({
      captureLocalDate: "2026-07-04",
      captureTakenLocal: "07:30",
      timeZone: LA,
      beachTime,
    });
    assert.deepEqual(result, {
      ok: true,
      captureLocalDate: "2026-07-04",
      captureTakenAt: "2026-07-04T14:30:00.000Z",
    });
  });

  it("accepts HH:mm:ss from browsers with step seconds, ignoring :00 only", () => {
    const ok = parseCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: "07:30:00", timeZone: LA, beachTime });
    assert.equal(ok.ok && ok.captureTakenAt, "2026-07-04T14:30:00.000Z");
  });

  it("date is required", () => {
    for (const date of ["", "  ", undefined, null]) {
      const result = parseCaptureFacts({ captureLocalDate: date, captureTakenLocal: "07:30", timeZone: LA, beachTime });
      assert.equal(result.ok, false);
    }
  });

  it("rejects invalid dates and times", () => {
    const bad: Array<[string, string]> = [
      ["2026-02-30", ""],
      ["2026-13-01", ""],
      ["07/04/2026", ""],
      ["2026-07-04", "25:00"],
      ["2026-07-04", "7:3"],
      ["2026-07-04", "07:30:15"],
      ["2026-07-04", "noon"],
      ["2026-07-04", "2026-07-05T07:30"], // legacy wall that disagrees with date
    ];
    for (const [captureLocalDate, captureTakenLocal] of bad) {
      const result = parseCaptureFacts({ captureLocalDate, captureTakenLocal, timeZone: LA, beachTime });
      assert.equal(result.ok, false, `${captureLocalDate} ${captureTakenLocal}`);
    }
  });

  it("rejects DST-gap time but still accepts the same date with unknown time", () => {
    const gap = parseCaptureFacts({ captureLocalDate: "2026-03-08", captureTakenLocal: "02:30", timeZone: LA, beachTime });
    assert.equal(gap.ok, false);
    const unknown = parseCaptureFacts({ captureLocalDate: "2026-03-08", captureTakenLocal: "", timeZone: LA, beachTime });
    assert.deepEqual(unknown, { ok: true, captureLocalDate: "2026-03-08", captureTakenAt: null });
  });

  it("timezone boundary: late beach-local evening keeps the beach-local date though UTC is next day", () => {
    const result = parseCaptureFacts({ captureLocalDate: "2026-12-31", captureTakenLocal: "23:30", timeZone: LA, beachTime });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.captureLocalDate, "2026-12-31");
    assert.equal(result.captureTakenAt, "2027-01-01T07:30:00.000Z");
  });

  it("timezone boundary: early morning east of UTC keeps beach-local date though UTC is previous day", () => {
    const result = parseCaptureFacts({ captureLocalDate: "2026-01-01", captureTakenLocal: "00:15", timeZone: "Pacific/Auckland", beachTime });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.captureLocalDate, "2026-01-01");
    assert.equal(result.captureTakenAt, "2025-12-31T11:15:00.000Z");
  });

  it("unknown beach timezone is rejected when a time is given", () => {
    const result = parseCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: "07:30", timeZone: "Mars/Olympus", beachTime });
    assert.equal(result.ok, false);
  });
});

describe("parseCaptureFacts with a Surf Drop", () => {
  const drop = {
    captureLocalDate: "2026-07-04",
    captureStartAt: "2026-07-04T13:00:00.000Z", // 06:00 LA
    captureEndAt: "2026-07-04T16:00:00.000Z", // 09:00 LA
  };

  it("unknown time is allowed when the date matches the drop", () => {
    const result = parseCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: "", timeZone: LA, drop, beachTime });
    assert.deepEqual(result, { ok: true, captureLocalDate: "2026-07-04", captureTakenAt: null });
  });

  it("date must match the drop date even when time is unknown", () => {
    const result = parseCaptureFacts({ captureLocalDate: "2026-07-05", captureTakenLocal: "", timeZone: LA, drop, beachTime });
    assert.equal(result.ok, false);
  });

  it("known time must fall inside [start, end) of the drop window", () => {
    const inside = parseCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: "06:00", timeZone: LA, drop, beachTime });
    assert.equal(inside.ok, true);
    const atEnd = parseCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: "09:00", timeZone: LA, drop, beachTime });
    assert.equal(atEnd.ok, false);
    const before = parseCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: "05:59", timeZone: LA, drop, beachTime });
    assert.equal(before.ok, false);
  });
});

describe("checkCaptureFactsShape (client preflight, no timezone)", () => {
  it("requires a valid date and allows an empty time", () => {
    assert.equal(checkCaptureFactsShape({ captureLocalDate: "2026-07-04", captureTakenLocal: "" }), null);
    assert.equal(checkCaptureFactsShape({ captureLocalDate: "2026-07-04", captureTakenLocal: "07:30" }), null);
    assert.notEqual(checkCaptureFactsShape({ captureLocalDate: "", captureTakenLocal: "" }), null);
    assert.notEqual(checkCaptureFactsShape({ captureLocalDate: "2026-02-30", captureTakenLocal: "" }), null);
    assert.notEqual(checkCaptureFactsShape({ captureLocalDate: "2026-07-04", captureTakenLocal: "24:00" }), null);
  });
});

describe("present non-string values are invalid, not unknown (correction 1 P2)", () => {
  for (const bad of [123, true, {}, []] as unknown[]) {
    it(`time ${JSON.stringify(bad)} is rejected by parse, preflight and bulk`, () => {
      const parsed = parseCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: bad, timeZone: LA, beachTime });
      assert.equal(parsed.ok, false);
      assert.notEqual(checkCaptureFactsShape({ captureLocalDate: "2026-07-04", captureTakenLocal: bad }), null);
      assert.equal(buildBulkCaptureFacts({ captureLocalDate: "2026-07-04", captureTakenLocal: bad }).ok, false);
    });
  }
});

describe("buildBulkCaptureFacts: one snapshot for the whole batch", () => {
  it("returns a frozen, trimmed snapshot; unknown time stays empty for every job", () => {
    const facts = buildBulkCaptureFacts({ captureLocalDate: " 2026-07-04 ", captureTakenLocal: "  " });
    assert.ok(facts.ok);
    if (!facts.ok) return;
    assert.deepEqual(facts.facts, { captureLocalDate: "2026-07-04", captureTakenLocal: "" });
    assert.ok(Object.isFrozen(facts.facts));
    const jobs = [1, 2, 3].map(() => ({ ...facts.facts }));
    assert.ok(jobs.every((job) => job.captureLocalDate === "2026-07-04" && job.captureTakenLocal === ""));
  });

  it("rejects the whole batch up front on an invalid date", () => {
    const facts = buildBulkCaptureFacts({ captureLocalDate: "", captureTakenLocal: "07:00" });
    assert.equal(facts.ok, false);
  });
});

describe("formatCaptureTime", () => {
  it("labels unknown time explicitly and shows known time beach-local", () => {
    assert.equal(formatCaptureTime(null, LA, beachTime.formatWallInTimeZone), "time not recorded");
    assert.equal(formatCaptureTime("2027-01-01T07:30:00.000Z", LA, beachTime.formatWallInTimeZone), "23:30 beach local");
  });
});

describe("source wiring (static)", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  it("forms no longer default or require a fabricated capture time", () => {
    const single = read("../src/components/studio/single-upload-form.tsx");
    const bulk = read("../src/components/studio/bulk-upload-queue.tsx");
    assert.doesNotMatch(single, /"09:00"/);
    assert.doesNotMatch(bulk, /"09:00"/);
    assert.doesNotMatch(single, /name="capture_taken_local"\s+required/);
  });

  it("server action delegates to parseCaptureFacts and validates the drop date/window", () => {
    const studio = read("../src/app/actions/studio.ts");
    assert.match(studio, /parseCaptureFacts\(/);
    assert.match(studio, /capture_taken_at: facts\.captureTakenAt/);
    assert.match(studio, /capture_start_at, capture_end_at/);
  });

  it("forward migration lets unknown-time drop media publish on date match and enforces beach-local date when time known", () => {
    const sql = read("../../../supabase/migrations/20261114010200_optional_capture_time.sql");
    assert.match(sql, /create or replace function public\.publish_owned_media/);
    assert.match(sql, /create or replace function public\.media_assets_mark_drop_capture_locked/);
    assert.doesNotMatch(sql, /m\.capture_taken_at is null\s*\n?\s*or/);
    assert.match(sql, /media_assets_capture_local_date_consistent/);
    assert.doesNotMatch(sql, /now\(\)\s*(::|as)\s*.*capture_taken_at/i);
  });
});
