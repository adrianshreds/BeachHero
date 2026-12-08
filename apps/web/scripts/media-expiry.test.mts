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
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);

// A database with a due set (sorted ids, all with one expiry time) that pages by cursor like due_published_media.
// By default: one item that finishes, one whose file cannot be removed, one the owner finishes while the job
// is between steps, one that is no longer due when marked.
function database({ ids = [BAD, GOOD, RACED, SKIPPED], due = ids.length, total = 40, overdue = 0, overdueAfter = 0 } = {}) {
  const calls: string[] = [];
  const pages: unknown[][] = [];
  const sorted = [...ids].sort();
  let overviews = 0;
  return {
    calls, pages,
    async query(text: string, values: unknown[] = []) {
      const name = text.match(/(expiry_overview|due_published_media|expire_media_\w+)/)?.[1] ?? text;
      calls.push(name);
      const id = values[0];
      switch (name) {
        case "expiry_overview":
          return { rows: [{ due: String(due), total: String(total), overdue: String(overviews++ === 0 ? overdue : overdueAfter) }] };
        case "due_published_media": {
          pages.push(values);
          const after = values[2] as string | null;
          return { rows: sorted.filter((m) => after === null || m > after).slice(0, Number(values[0])).map((media_id) => ({
            media_id, published_at: PUBLISHED, expires_at: EXPIRES, expires_key: "2026-12-02 06:00:00.123456+00", file_kinds: ["original", "rendition"] })) };
        }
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
const noStore = { async remove() { throw new Error("must not run"); } } as never;

test("the kill switch: unset or empty is a dry run, only the exact words count, anything else is refused", () => {
  assert.equal(expiryMode(undefined), "dry-run");
  assert.equal(expiryMode(""), "dry-run");
  assert.equal(expiryMode("dry-run"), "dry-run");
  assert.equal(expiryMode("apply"), "apply");
  assert.equal(expiryMode("off"), "off");
  for (const value of [" apply", "apply ", "apply\n", "Apply", "APPLY", "yes", "true", "1", "applied", "dryrun", "dry_run", "on", "delete", "apply;"]) {
    assert.equal(expiryMode(value), null, JSON.stringify(value));
  }
});

test("the tripwire refuses more than --max-due, or from 3 due items more than half the library", () => {
  assert.equal(tripwire(10, 1000, 10), null);
  assert.equal(tripwire(11, 1000, 10), "max_due");
  assert.equal(tripwire(6, 9, 10), "library_share", "a clock jump in a 9-item library");
  assert.equal(tripwire(3, 5, 10), "library_share");
  assert.equal(tripwire(3, 6, 10), null);
  assert.equal(tripwire(2, 2, 10), null, "one or two items may expire whatever the library size");
  assert.equal(tripwire(0, 0, 10), null);
});

test("an item that cannot be finished is reported by id and error kind; the others finish or are skipped", async () => {
  const db = database();
  const reported: [string, string][] = [];
  const report = await expirePublishedMedia(db, failingStore as never, {
    maxDue: 100, apply: true, onFailure: (id, kind) => reported.push([id, kind]),
  });
  assert.deepEqual(report, { due: 4, total: 40, refused: null, overridden: null, listed: 4, batches: 1, expired: 1, gone: 1, files: 3, failed: 1, overdue: 0 });
  assert.deepEqual(reported, [[BAD, "Error EACCES"]]);
  assert.ok(!JSON.stringify(reported).includes("secret-path"), "the error text, which can hold a path, is never reported");
  assert.equal(db.calls.filter((c) => c === "expire_media_finish").length, 1, "only the good item reached finish");
});

test("one run walks 120 due items in batches of 50 with a cursor, and stops at --max-items", async () => {
  const ids = numbered(120);
  const db = database({ ids, total: 1000 });
  const store = { async remove() { return "removed" as const; } };
  const report = await expirePublishedMedia(db, store as never, { batch: 50, maxItems: 500, maxDue: 200, apply: true });
  assert.equal(report.expired, 120);
  assert.equal(report.batches, 3);
  assert.deepEqual(db.pages.map((page) => page[0]), [50, 50, 50, 50], "three full or partial batches and a last empty look");
  assert.deepEqual(db.pages[1], [50, "2026-12-02 06:00:00.123456+00", ids[49]], "the cursor is the database's own text, microseconds intact");
  const capped = database({ ids, total: 1000 });
  const partial = await expirePublishedMedia(capped, store as never, { batch: 50, maxItems: 70, maxDue: 200, apply: true });
  assert.equal(partial.expired, 70);
  assert.deepEqual(capped.pages.map((page) => page[0]), [50, 20]);
});

test("a dry run lists ids, dates and file kinds, and changes nothing", async () => {
  const db = database();
  const items: unknown[] = [];
  const report = await expirePublishedMedia(db, noStore,
    { batch: 2, maxItems: 3, maxDue: 100, apply: false, onItem: (item) => items.push(item), onFailure: () => assert.fail("no failure on a dry run") });
  assert.equal(report.listed, 3, "--max-items is honoured");
  assert.ok(db.calls.every((c) => c === "expiry_overview" || c === "due_published_media"));
  assert.deepEqual(items[0], { mediaId: GOOD, publishedAt: PUBLISHED.toISOString(), expiresAt: EXPIRES.toISOString(), fileKinds: ["original", "rendition"] });
});

test("a tripped apply deletes nothing and lists nothing; a tripped dry run still lists for review", async () => {
  const over = database({ ids: numbered(11), total: 1000 });
  assert.equal((await expirePublishedMedia(over, noStore, { maxDue: 10, apply: true })).refused, "max_due");
  assert.deepEqual(over.calls, ["expiry_overview"]);
  const small = database({ ids: numbered(6), total: 9 });
  assert.equal((await expirePublishedMedia(small, noStore, { maxDue: 10, apply: true })).refused, "library_share");
  assert.deepEqual(small.calls, ["expiry_overview"]);
  const review = database({ ids: numbered(11), total: 1000 });
  const report = await expirePublishedMedia(review, noStore, { maxDue: 10, apply: false });
  assert.equal(report.refused, "max_due");
  assert.equal(report.listed, 11);
});

test("--accept-due passes the tripwire only when it equals the due count, and says which rule it skipped", async () => {
  const store = { async remove() { return "removed" as const; } };
  const wrong = database({ ids: numbered(6), total: 9 });
  const refused = await expirePublishedMedia(wrong, store as never, { maxDue: 10, acceptDue: 5, apply: true });
  assert.equal(refused.refused, "accept_mismatch");
  assert.deepEqual(wrong.calls, ["expiry_overview"], "a wrong count deletes nothing");
  const right = database({ ids: numbered(6), total: 9 });
  const accepted = await expirePublishedMedia(right, store as never, { maxDue: 10, acceptDue: 6, apply: true });
  assert.equal(accepted.refused, null);
  assert.equal(accepted.overridden, "library_share");
  assert.equal(accepted.expired, 6);
  const unneeded = database({ ids: numbered(2), total: 9 });
  assert.equal((await expirePublishedMedia(unneeded, store as never, { maxDue: 10, acceptDue: 3, apply: true })).refused, "accept_mismatch",
    "even when the tripwire would pass, a stated count must be right");
});

test("overdue items are reported after an apply run, and before any other run", async () => {
  const dry = database({ overdue: 2 });
  assert.equal((await expirePublishedMedia(dry, noStore, { maxDue: 100, apply: false })).overdue, 2);
  const store = { async remove() { return "removed" as const; } };
  const cleared = database({ ids: [GOOD], overdue: 1, overdueAfter: 0 });
  assert.equal((await expirePublishedMedia(cleared, store as never, { maxDue: 100, apply: true })).overdue, 0, "counted again after deleting");
  const stuck = database({ ids: numbered(11), total: 1000, overdue: 11 });
  assert.equal((await expirePublishedMedia(stuck, store as never, { maxDue: 10, apply: true })).overdue, 11, "a refused run keeps the overdue count");
});

// The command line, without a database: the switch is read before anything is opened.
function cli(env: Record<string, string>, args: string[] = ["--apply"]) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/media-expiry.mts", ...args], {
    encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env }, timeout: 30_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("an unknown or padded value is refused with exit 1 before the database is opened", () => {
  for (const value of ["aply", " apply", "APPLY"]) {
    const typo = cli({ BEACHHERO_MEDIA_EXPIRY: value });
    assert.equal(typo.status, 1, value);
    assert.match(typo.output, /refused/);
  }
  for (const value of ["0", " 10", "10 ", "1e3", "-5", "ten", "1000000"]) {
    const bad = cli({ BEACHHERO_MEDIA_EXPIRY: "dry-run", BEACHHERO_MEDIA_EXPIRY_MAX_DUE: value, BEACHHERO_SWEEP_DB_URL: "x" });
    assert.equal(bad.status, 1, value);
    assert.match(bad.output, /BEACHHERO_MEDIA_EXPIRY_MAX_DUE must be a whole number/, value);
  }
});

test("off still needs the database (it checks for overdue items) and fails loudly without it, deleting nothing", () => {
  const off = cli({ BEACHHERO_MEDIA_EXPIRY: "off", BEACHHERO_SWEEP_DB_URL: "postgresql://bh_sweep:Secret-Sweep-Word@127.0.0.1:1/beachhero" });
  assert.notEqual(off.status, 0);
  assert.match(off.output, /disabled/);
  assert.doesNotMatch(off.output, /Secret-Sweep-Word/);
});

test("a dry run that cannot reach the database fails without printing the login or the media path", () => {
  const root = mkdtempSync(join(tmpdir(), "bh-expiry-root-"));
  try {
    const run = cli({ BEACHHERO_MEDIA_EXPIRY: "dry-run", BEACHHERO_MEDIA_ROOT: root,
      BEACHHERO_SWEEP_DB_URL: "postgresql://bh_sweep:Secret-Sweep-Word@127.0.0.1:1/beachhero" });
    assert.notEqual(run.status, 0);
    assert.doesNotMatch(run.output, /Secret-Sweep-Word/);
    assert.doesNotMatch(run.output, /inventory complete/, "a dry run that fails never claims a completed inventory");
    assert.notEqual(cli({ BEACHHERO_MEDIA_EXPIRY: "dry-run", BEACHHERO_MEDIA_ROOT: root, BEACHHERO_SWEEP_DB_URL: "x" }, ["--accept-due=0"]).status, 0,
      "--accept-due must be a positive whole number");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
