// HERO-5 check-in durations: the role limits, the picker's clamping, the server's parsing and the countdown text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CHECK_IN_MAX_HOURS, DEFAULT_CHECK_IN_HOURS, EXPIRY_RECHECK_MS, expiryCheckDelay, hourChoices, hoursForActivity, minutesLeft,
  parseCheckInHours,
} from "../src/lib/check-in-hours.ts";
import { formatDuration, formatHoursMinutes } from "../src/lib/i18n/messages.ts";

test("surfing allows 1 to 4 whole hours, behind a camera 1 to 8; the first choice is 2 hours", () => {
  assert.deepEqual(CHECK_IN_MAX_HOURS, { surfing: 4, filming: 8 });
  assert.equal(DEFAULT_CHECK_IN_HOURS, 2);
  assert.deepEqual(hourChoices("surfing"), [1, 2, 3, 4]);
  assert.deepEqual(hourChoices("filming"), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("a role change keeps a picked duration the new role allows, and clamps a longer one to its maximum", () => {
  assert.equal(hoursForActivity("surfing", 2), 2);
  assert.equal(hoursForActivity("filming", 2), 2);
  assert.equal(hoursForActivity("surfing", 4), 4);
  assert.equal(hoursForActivity("surfing", 5), 4);
  assert.equal(hoursForActivity("surfing", 8), 4);
  assert.equal(hoursForActivity("filming", 4), 4, "camera to surfing and back keeps 4");
  assert.equal(hoursForActivity("filming", 8), 8);
  for (const broken of [0, -1, 1.5, NaN]) assert.equal(hoursForActivity("filming", broken), 2);
});

test("the server accepts only whole hours within the role's limit", () => {
  for (const [value, hours] of [["1", 1], ["4", 4]] as const) assert.equal(parseCheckInHours("surfing", value), hours);
  for (const [value, hours] of [["1", 1], ["4", 4], ["8", 8]] as const) assert.equal(parseCheckInHours("filming", value), hours);
  for (const value of ["5", "8", "0"]) assert.equal(parseCheckInHours("surfing", value), null, `surfing ${value}`);
  for (const value of ["9", "0", "-1", "2.5", "2e0", " 2", "02", "", "99", "4294967298", "Infinity", "NaN"]) {
    assert.equal(parseCheckInHours("filming", value), null, `filming ${JSON.stringify(value)}`);
  }
  for (const value of [null, undefined, 2, ["2"], {}]) assert.equal(parseCheckInHours("filming", value), null);
});

test("time left counts whole minutes up, and is 0 once it has run out", () => {
  assert.equal(minutesLeft(8 * 3_600_000), 480, "a fresh 8-hour check-in shows 8 hours");
  assert.equal(minutesLeft(119 * 60_000 + 500), 120);
  assert.equal(minutesLeft(90_000), 2);
  assert.equal(minutesLeft(1_000), 1);
  for (const none of [0, -1, -600_000, NaN, Infinity * -1]) assert.equal(minutesLeft(none), 0);
});

test("the server is asked again just after the time left, and only every few seconds once none is left", () => {
  assert.equal(expiryCheckDelay(120_000), 120_500);
  assert.equal(expiryCheckDelay(1), 501);
  for (const none of [0, -1, -360_000, NaN]) assert.equal(expiryCheckDelay(none), EXPIRY_RECHECK_MS);
  assert.equal(EXPIRY_RECHECK_MS, 5_000);
  assert.equal(expiryCheckDelay(40 * 86_400_000), 2 ** 31 - 1, "never beyond what setTimeout can wait");
});

test("durations read naturally in English and Costa Rican Spanish", () => {
  assert.equal(formatHoursMinutes("en", 480), "8 hours");
  assert.equal(formatHoursMinutes("en", 61), "1 hour and 1 minute");
  assert.equal(formatHoursMinutes("en", 119), "1 hour and 59 minutes");
  assert.equal(formatHoursMinutes("en", 1), "1 minute");
  assert.equal(formatHoursMinutes("es-CR", 240), "4 horas");
  assert.equal(formatHoursMinutes("es-CR", 61), "1 hora y 1 minuto");
  assert.equal(formatHoursMinutes("es-CR", 5), "5 minutos");
  assert.equal(formatDuration("en", 60), "1 hour");
  assert.equal(formatDuration("es-CR", 8 * 60), "8 horas");
});

test("the database enforces the same limits as the app", () => {
  const migration = readFileSync(new URL("../../../db/migrations/20261211090000_check_in_durations.sql", import.meta.url), "utf8");
  assert.match(migration, /activity = 'surfing' and hours between 1 and 4/);
  assert.match(migration, /activity = 'filming' and hours between 1 and 8/);
  assert.match(migration, /when 'surfing' then 4 when 'filming' then 8/);
});
