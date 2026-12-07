import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { expirePublishedMedia, expiryMode, tripwire } from "./lib/media-expiry.mts";

const GOOD = "11111111-1111-4111-8111-111111111111";
const BAD = "22222222-2222-4222-8222-222222222222";
const RACED = "33333333-3333-4333-8333-333333333333";
const SKIPPED = "44444444-4444-4444-8444-444444444444";
const PUBLISHED = new Date("2026-11-01T18:00:00Z");
const EXPIRES = new Date("2026-12-02T06:00:00Z");

// A database that knows four due items: one that finishes, one whose file cannot be removed, one the
// owner finishes while the job is between steps, one that is no longer due when marked.
function database({ due = 4, total = 40 } = {}) {
  const calls: string[] = [];
  return {
    calls,
    async query(text: string, values: unknown[] = []) {
      const name = text.match(/(expiry_overview|due_published_media|expire_media_\w+)/)?.[1] ?? text;
      calls.push(name);
      const id = values[0];
      switch (name) {
        case "expiry_overview": return { rows: [{ due: String(due), total: String(total) }] };
        case "due_published_media":
          return { rows: [BAD, GOOD, RACED, SKIPPED].slice(0, Number(values[0])).map((media_id) => ({
            media_id, published_at: PUBLISHED, expires_at: EXPIRES, file_kinds: ["original", "rendition"] })) };
        case "expire_media_begin": return { rows: [{ state: id === SKIPPED ? "skip" : "marked" }] };
        case "expire_media_files": return { rows: [{ kind: "original", object_id: `${id}` }, { kind: "rendition", object_id: GOOD }] };
        case "expire_media_file_removed": return { rows: [{ state: id === RACED ? "gone" : "removed" }] };
        case "expire_media_finish": return { rows: [{ state: "expired" }] };
        default: return { rows: [] };
      }
    },
  };
}

const failingStore = { async remove(_kind: string, id: string) {
  if (id === BAD) throw Object.assign(new Error("EACCES: permission denied, unlink '/var/lib/beachhero/media/originals/22/secret-path'"), { code: "EACCES" });
  return "removed" as const;
} };

test("the kill switch: unset is a dry run, only exact values count, anything else is refused", () => {
  assert.equal(expiryMode(undefined), "dry-run");
  assert.equal(expiryMode(""), "dry-run");
  assert.equal(expiryMode("dry-run"), "dry-run");
  assert.equal(expiryMode(" Apply "), "apply");
  assert.equal(expiryMode("off"), "off");
  for (const value of ["yes", "true", "1", "applied", "dryrun", "on", "delete"]) assert.equal(expiryMode(value), null, value);
});

test("the tripwire refuses more than --max-due, or at least 10 that are more than half the library", () => {
  assert.equal(tripwire(100, 1000, 100), null);
  assert.equal(tripwire(101, 1000, 100), "max_due");
  assert.equal(tripwire(10, 19, 100), "library_share");
  assert.equal(tripwire(10, 20, 100), null);
  assert.equal(tripwire(9, 9, 100), null, "a small library can expire entirely");
  assert.equal(tripwire(0, 0, 100), null);
});

test("an item that cannot be finished is reported by id and error kind; the others finish or are skipped", async () => {
  const db = database();
  const reported: [string, string][] = [];
  const report = await expirePublishedMedia(db, failingStore as never, {
    limit: 50, maxDue: 100, apply: true, onFailure: (id, kind) => reported.push([id, kind]),
  });
  assert.deepEqual(report, { due: 4, total: 40, refused: null, listed: 4, expired: 1, gone: 1, files: 3, failed: 1 });
  assert.deepEqual(reported, [[BAD, "Error EACCES"]]);
  assert.ok(!JSON.stringify(reported).includes("secret-path"), "the error text, which can hold a path, is never reported");
  assert.equal(db.calls.filter((c) => c === "expire_media_finish").length, 1, "only the good item reached finish");
});

test("a dry run lists ids, dates and file kinds, and changes nothing", async () => {
  const db = database();
  const items: unknown[] = [];
  const report = await expirePublishedMedia(db, { async remove() { throw new Error("must not run"); } } as never,
    { limit: 2, maxDue: 100, apply: false, onItem: (item) => items.push(item), onFailure: () => assert.fail("no failure on a dry run") });
  assert.deepEqual(report, { due: 4, total: 40, refused: null, listed: 2, expired: 0, gone: 0, files: 0, failed: 0 });
  assert.deepEqual(db.calls, ["expiry_overview", "due_published_media"]);
  assert.deepEqual(items[0], { mediaId: BAD, publishedAt: PUBLISHED.toISOString(), expiresAt: EXPIRES.toISOString(), fileKinds: ["original", "rendition"] });
  assert.equal(items.length, 2, "--limit is honoured");
});

test("a tripped apply deletes nothing and lists nothing; a tripped dry run still lists for review", async () => {
  const store = { async remove() { throw new Error("must not run"); } } as never;
  const over = database({ due: 101, total: 1000 });
  assert.equal((await expirePublishedMedia(over, store, { limit: 50, maxDue: 100, apply: true })).refused, "max_due");
  assert.deepEqual(over.calls, ["expiry_overview"]);
  const half = database({ due: 12, total: 20 });
  assert.equal((await expirePublishedMedia(half, store, { limit: 50, maxDue: 100, apply: true })).refused, "library_share");
  assert.deepEqual(half.calls, ["expiry_overview"]);
  const review = database({ due: 101, total: 1000 });
  const report = await expirePublishedMedia(review, store, { limit: 50, maxDue: 100, apply: false });
  assert.equal(report.refused, "max_due");
  assert.deepEqual(review.calls, ["expiry_overview", "due_published_media"]);
});

test("nothing due: one count query and nothing else", async () => {
  const db = database({ due: 0, total: 5 });
  const report = await expirePublishedMedia(db, failingStore as never, { limit: 50, maxDue: 100, apply: true });
  assert.equal(report.listed, 0);
  assert.deepEqual(db.calls, ["expiry_overview"]);
});

// The command line, without a database: the switch is read before anything is opened.
function cli(env: Record<string, string>, args: string[] = ["--apply"]) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts", ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env }, timeout: 30_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("off exits 0 at once and says so; an unknown value is refused with exit 1; neither needs the database", () => {
  const off = cli({ BEACHHERO_MEDIA_EXPIRY: "off" });
  assert.equal(off.status, 0);
  assert.match(off.output, /disabled/);
  const typo = cli({ BEACHHERO_MEDIA_EXPIRY: "aply" });
  assert.equal(typo.status, 1);
  assert.match(typo.output, /refused/);
  assert.doesNotMatch(typo.output, /aply/, "the raw value is not echoed");
});

test("a dry run that cannot reach the database fails without printing the login or the media path", () => {
  const root = mkdtempSync(join(tmpdir(), "bh-expiry-root-"));
  try {
    const run = cli({ BEACHHERO_MEDIA_EXPIRY: "dry-run", BEACHHERO_MEDIA_ROOT: root,
      BEACHHERO_SWEEP_DB_URL: "postgresql://bh_sweep:Secret-Sweep-Word@127.0.0.1:1/beachhero" });
    assert.notEqual(run.status, 0);
    assert.match(run.output, /dry run/);
    assert.doesNotMatch(run.output, /Secret-Sweep-Word/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
