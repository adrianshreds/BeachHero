import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { diskRoom, reservePercent } from "../src/lib/storage/disk-guard.ts";
import { looksLikeMedia, readHead } from "../src/lib/media/signature.ts";
import { globalSlots } from "../src/lib/media/upload-slot.ts";
import { mediaStore } from "../src/lib/storage/index.ts";

test("the disk guard refuses an upload that would eat the reserve, and fails closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bh-disk-"));
  try {
    const small = await diskRoom(dir, 1, 5);
    assert.equal(small.ok, true);
    assert.ok(small.total > 0 && small.free > 0);
    assert.equal((await diskRoom(dir, small.free, 5)).ok, false, "taking all free space leaves no reserve");
    assert.equal((await diskRoom(dir, 0, 90)).ok, small.free >= small.total * 0.9, "the reserve percentage applies");
    assert.equal((await diskRoom(join(dir, "missing"), 1)).ok, false, "an unmeasurable filesystem has no room");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(reservePercent({}), 20);
  assert.equal(reservePercent({ BEACHHERO_MEDIA_RESERVE_PERCENT: "1" }), 5);
  assert.equal(reservePercent({ BEACHHERO_MEDIA_RESERVE_PERCENT: "99" }), 90);
  assert.equal(reservePercent({ BEACHHERO_MEDIA_RESERVE_PERCENT: "abc" }), 20);
});

test("upload slot count has sane bounds", () => {
  assert.equal(globalSlots({}), 3);
  assert.equal(globalSlots({ BEACHHERO_UPLOAD_SLOTS: "0" }), 1);
  assert.equal(globalSlots({ BEACHHERO_UPLOAD_SLOTS: "50" }), 8);
  assert.equal(globalSlots({ BEACHHERO_UPLOAD_SLOTS: "x" }), 3);
});

test("a file that cannot be what it claims is recognised from its first bytes", async () => {
  const bytes = (...values: number[]) => Uint8Array.from(values);
  const text = (value: string) => new TextEncoder().encode(value);
  assert.equal(looksLikeMedia("image/jpeg", bytes(0xff, 0xd8, 0xff, 0xe0)), true);
  assert.equal(looksLikeMedia("image/jpeg", text("not a photo at all")), false);
  assert.equal(looksLikeMedia("image/png", bytes(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)), true);
  assert.equal(looksLikeMedia("image/webp", text("RIFF\0\0\0\0WEBPVP8 ")), true);
  assert.equal(looksLikeMedia("image/webp", text("RIFF\0\0\0\0WAVEfmt ")), false);
  assert.equal(looksLikeMedia("video/webm", bytes(0x1a, 0x45, 0xdf, 0xa3, 1)), true);
  assert.equal(looksLikeMedia("video/mp4", text("\0\0\0\x20ftypisom")), true);
  assert.equal(looksLikeMedia("video/quicktime", text("\0\0\0\x08wide\0\0\0\0")), true);
  assert.equal(looksLikeMedia("video/mp4", text("<html>junk</html>")), false);
  assert.equal(looksLikeMedia("video/mp4", bytes(0, 0, 0)), false);
  assert.equal(looksLikeMedia("text/plain", text("hello")), false);
  const head = await readHead(new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), 4);
  assert.deepEqual([...head], [1, 2, 3, 4]);
});

test("the hosted store refuses a media root that other accounts can enter", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bh-root-"));
  const before = { root: process.env.BEACHHERO_MEDIA_ROOT, deployment: process.env.BEACHHERO_DEPLOYMENT };
  try {
    process.env.BEACHHERO_MEDIA_ROOT = dir;
    process.env.BEACHHERO_DEPLOYMENT = "hosted";
    chmodSync(dir, 0o755);
    await assert.rejects(mediaStore().stat("original", "00000000-0000-4000-8000-000000000001"), /0700/);
    await assert.rejects(mediaStore().remove("original", "00000000-0000-4000-8000-000000000001"), /0700/);
    chmodSync(dir, 0o700);
    assert.equal(await mediaStore().stat("original", "00000000-0000-4000-8000-000000000001"), null, "a fixed root works at once");
    // Local development and tests do not need the check.
    process.env.BEACHHERO_DEPLOYMENT = "local";
    chmodSync(dir, 0o755);
    assert.equal(await mediaStore().stat("original", "00000000-0000-4000-8000-000000000001"), null);
  } finally {
    for (const [name, value] of [["BEACHHERO_MEDIA_ROOT", before.root], ["BEACHHERO_DEPLOYMENT", before.deployment]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the disk alert check fails below the free-space reserve and passes above it", () => {
  const dir = mkdtempSync(join(tmpdir(), "bh-space-"));
  const check = (...args: string[]) => spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-root-check.mts", "--space-only", "--min-free-gb", "0", ...args], {
    cwd: new URL("..", import.meta.url).pathname, encoding: "utf8", env: { PATH: process.env.PATH, BEACHHERO_MEDIA_ROOT: dir },
  });
  try {
    assert.equal(check("--min-free-percent", "0.1").status, 0);
    const low = check("--min-free-percent", "100");
    assert.equal(low.status, 1);
    assert.match(low.stderr, /of the media filesystem is free/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("upload pace: a deadline that scales with size and a minimum speed after a grace period", async () => {
  const { deadlineFor, pacePolicy, startPace } = await import("../src/lib/media/upload-pace.ts");
  const policy = pacePolicy({});
  assert.deepEqual(policy, { minBytesPerSecond: 100_000, graceMs: 30_000, maxDeadlineMs: 1_800_000 });
  assert.equal(deadlineFor(0, policy), 60_000);
  assert.equal(deadlineFor(150_000_000, policy), 1_560_000, "a full clip at the minimum speed fits");
  assert.equal(deadlineFor(10_000_000_000, policy), 1_800_000, "never longer than 30 minutes");
  assert.equal(pacePolicy({ BEACHHERO_UPLOAD_MIN_BPS: "abc" }).minBytesPerSecond, 100_000);

  // A body that sends nothing is cut at the end of the grace period; one at speed is not.
  const stalled = startPace(5_000_000, { minBytesPerSecond: 100_000, graceMs: 300, maxDeadlineMs: 30_000 });
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(stalled.signal.aborted, true);
  assert.equal(stalled.reason(), "slow");
  const steady = startPace(5_000_000, { minBytesPerSecond: 100_000, graceMs: 300, maxDeadlineMs: 30_000 });
  const feed = setInterval(() => steady.count(50_000), 100);
  await new Promise((resolve) => setTimeout(resolve, 700));
  clearInterval(feed);
  assert.equal(steady.signal.aborted, false);
  steady.stop();
  const late = startPace(5_000_000, { minBytesPerSecond: 1_000, graceMs: 100_000, maxDeadlineMs: 500 });
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(late.reason(), "deadline");
});
