import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canSurferConfirmSession,
  canSurferDeleteSession,
  canSurferEditSession,
  eligibleMinutesForDisplay,
  presentSessionConfirmation,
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
    assert.equal(canSurferConfirmSession("draft", "pending"), true);
    assert.equal(canSurferConfirmSession("draft", "skipped"), true);
    assert.equal(canSurferConfirmSession("corrected", "pending"), true);
    assert.equal(canSurferConfirmSession("rejected", "no"), false);
    assert.equal(canSurferConfirmSession("eligible", "yes"), false);
    assert.match(
      presentSessionConfirmation("pending").description,
      /Did you surf/i,
    );
    assert.equal(eligibleMinutesForDisplay("submitted", 120), 0);
    assert.equal(eligibleMinutesForDisplay("eligible", 120), 120);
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
