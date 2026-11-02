import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canSurferDeleteSession,
  canSurferEditSession,
  presentSessionStatus,
} from "../src/lib/sessions/status.ts";
import {
  addCalendarDay,
  beachLocalDateAndTimesToUtc,
} from "../src/lib/auth/beach-time.ts";

describe("session status helpers", () => {
  it("labels review states without claiming GPS verification", () => {
    assert.match(presentSessionStatus("draft").description, /not submitted/i);
    assert.match(presentSessionStatus("submitted").description, /not awarded/i);
    assert.equal(canSurferEditSession("draft"), true);
    assert.equal(canSurferEditSession("eligible"), false);
    assert.equal(canSurferDeleteSession("draft"), true);
    assert.equal(canSurferDeleteSession("submitted"), false);
  });
});

describe("overnight beach-local session windows", () => {
  it("rolls end time to the next local day when needed", () => {
    const range = beachLocalDateAndTimesToUtc({
      localSurfDate: "2026-08-01",
      startTime: "22:00",
      endTime: "01:30",
      timeZone: "America/Los_Angeles",
    });
    assert.ok(range.endUtc > range.startUtc);
    assert.equal(addCalendarDay("2026-08-01", 1), "2026-08-02");
  });
});
