import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityDays, activityLevel, activityTotal, activityWeeks, addDays, defaultActivityDay, moveActivityDay, parseActivity, weekday,
} from "../src/lib/profile/activity.ts";

const clip = (id: number, caption: string | null = `Sample ${id}`) => ({
  id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`, beach: "Sample beach", caption, captured_on: "2026-11-30",
});

test("the window is 30 Costa Rica days ending today, and both edges are kept", () => {
  const activity = parseActivity("2026-12-07", [
    { day: "2026-11-07", clips: 4, available: [clip(1)] }, // the day before the window
    { day: "2026-11-08", clips: 1, available: [clip(2)] }, // first day
    { day: "2026-12-07", clips: 2, available: [clip(3), clip(4, "  ")] }, // today
    { day: "2026-12-08", clips: 1, available: [] }, // tomorrow
    { day: "2026-12-06", clips: 0, available: [] },
    { day: "2026-02-30", clips: 1, available: [] },
  ]);
  assert.ok(activity);
  assert.equal(activity.first, "2026-11-08");
  assert.deepEqual(activity.days.map((day) => day.day), ["2026-11-08", "2026-12-07"]);
  assert.equal(activityTotal(activity), 3);
  assert.equal(defaultActivityDay(activity), "2026-12-07");
  assert.equal(activity.days[1].available[1].caption, null);
  assert.equal(activityDays(activity).length, 30);
  assert.equal(activityDays(activity)[0].day, "2026-11-08");
  assert.equal(parseActivity("2026-12-32", []), null);
});

test("an empty window has no default day", () => {
  const activity = parseActivity("2026-12-07", null)!;
  assert.equal(activityTotal(activity), 0);
  assert.equal(defaultActivityDay(activity), null);
});

test("links never exceed the day's count and skip malformed entries", () => {
  const activity = parseActivity("2026-12-07", [
    { day: "2026-12-01", clips: 1, available: [{ id: "x", beach: "B", captured_on: "2026-12-01" }, clip(5), clip(6)] },
  ])!;
  assert.deepEqual(activity.days[0].available.map((item) => item.id), [clip(5).id]);
});

test("weeks start on Monday and keep Sunday at the bottom", () => {
  assert.equal(weekday("2026-12-07"), 0); // a Monday
  assert.equal(weekday("2026-12-06"), 6); // a Sunday
  const activity = parseActivity("2026-12-07", [{ day: "2026-12-06", clips: 3, available: [] }, { day: "2026-11-30", clips: 1, available: [] }])!;
  const weeks = activityWeeks(activity);
  // 2026-11-08 is a Sunday, so the first week holds one day and the last week only today.
  assert.equal(weeks.length, 6);
  assert.deepEqual(weeks[0].map((cell) => cell?.day ?? null), [null, null, null, null, null, null, "2026-11-08"]);
  assert.deepEqual(weeks[5].map((cell) => cell?.day ?? null), ["2026-12-07", null, null, null, null, null, null]);
  assert.equal(weeks.flat().filter(Boolean).length, 30);
  assert.equal(weeks[4][6]?.level, 4);
  assert.equal(weeks[4][0]?.level, 2);
  assert.equal(weeks[4][1]?.level, 0);
});

test("levels scale with the busiest day", () => {
  assert.equal(activityLevel(0, 5), 0);
  assert.equal(activityLevel(1, 1), 4);
  assert.equal(activityLevel(1, 20), 1);
  assert.equal(activityLevel(10, 20), 2);
  assert.equal(activityLevel(20, 20), 4);
});

test("keyboard moves stay inside the window", () => {
  const activity = parseActivity("2026-12-07", [])!;
  assert.equal(moveActivityDay(activity, "2026-12-01", "ArrowDown"), "2026-12-02");
  assert.equal(moveActivityDay(activity, "2026-12-01", "ArrowUp"), "2026-11-30");
  assert.equal(moveActivityDay(activity, "2026-12-01", "ArrowRight"), "2026-12-01");
  assert.equal(moveActivityDay(activity, "2026-11-20", "ArrowRight"), "2026-11-27");
  assert.equal(moveActivityDay(activity, "2026-11-10", "ArrowLeft"), "2026-11-10");
  assert.equal(moveActivityDay(activity, "2026-11-08", "ArrowUp"), "2026-11-08");
  assert.equal(moveActivityDay(activity, "2026-11-20", "Home"), "2026-11-08");
  assert.equal(moveActivityDay(activity, "2026-11-20", "End"), "2026-12-07");
  assert.equal(moveActivityDay(activity, "2026-11-20", "a"), null);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});
