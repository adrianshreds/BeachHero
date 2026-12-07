import assert from "node:assert/strict";
import { test } from "node:test";
import { errorKind, expireStaleDrafts } from "./lib/draft-expiry.mts";

const GOOD = "11111111-1111-4111-8111-111111111111";
const BAD = "22222222-2222-4222-8222-222222222222";

// A database that knows two stale drafts, each with one file.
function database() {
  const calls: string[] = [];
  return {
    calls,
    async query(text: string, values: unknown[] = []) {
      calls.push(text.match(/(stale_drafts|expire_draft_\w+)/)?.[1] ?? text);
      if (text.includes("stale_drafts")) return { rows: [{ media_id: BAD }, { media_id: GOOD }] };
      if (text.includes("expire_draft_begin")) return { rows: [{ state: "marked" }] };
      if (text.includes("expire_draft_files")) return { rows: [{ kind: "original", object_id: `${values[0]}` }] };
      if (text.includes("expire_draft_finish")) return { rows: [{ state: "expired" }] };
      return { rows: [] };
    },
  };
}

test("a draft that cannot be finished is reported with its id and error kind, and the others go on", async () => {
  const db = database();
  const store = { async remove(_kind: string, id: string) {
    if (id === BAD) throw Object.assign(new Error("EACCES: permission denied, unlink '/var/lib/beachhero/media/originals/22/secret-path'"), { code: "EACCES" });
    return "removed" as const;
  } };
  const reported: [string, string][] = [];
  const report = await expireStaleDrafts(db, store as never, {
    olderThanHours: 48, limit: 10, apply: true, onFailure: (id, kind) => reported.push([id, kind]),
  });
  assert.deepEqual(report, { drafts: 1, files: 1, failed: 1 });
  assert.deepEqual(reported, [[BAD, "Error EACCES"]]);
  assert.ok(!JSON.stringify(reported).includes("secret-path"), "the error text, which can hold a path, is never reported");
  assert.ok(db.calls.includes("expire_draft_finish"), "the good draft was finished");
});

test("a dry run changes and reports nothing", async () => {
  const db = database();
  const report = await expireStaleDrafts(db, { async remove() { throw new Error("must not run"); } } as never,
    { olderThanHours: 48, limit: 10, apply: false, onFailure: () => assert.fail("no failure on a dry run") });
  assert.deepEqual(report, { drafts: 2, files: 0, failed: 0 });
  assert.deepEqual(db.calls, ["stale_drafts"]);
});

test("error kinds carry a class and a safe code only", () => {
  assert.equal(errorKind(new TypeError("x")), "TypeError");
  assert.equal(errorKind(Object.assign(new Error("x"), { code: "57014" })), "Error 57014");
  assert.equal(errorKind(Object.assign(new Error("x"), { code: "has spaces and a path /etc/passwd" })), "Error");
  assert.equal(errorKind("text with a path"), "unknown");
});
