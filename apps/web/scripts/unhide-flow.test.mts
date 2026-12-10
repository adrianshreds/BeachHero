import assert from "node:assert/strict";
import { test } from "node:test";
import { unhideMediaFlow, type UnhideClient } from "../src/lib/media/unhide.ts";

type Step = { data: unknown; error: { code?: string; message?: string } | null };
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORIGINAL = "11111111-1111-4111-8111-111111111111";
const RENDITION = "22222222-2222-4222-8222-222222222222";
const FILES: Step = { data: [{ kind: "original", object_id: ORIGINAL }, { kind: "rendition", object_id: RENDITION }], error: null };
const ok = (data: unknown): Step => ({ data, error: null });

// A fake database and disk. `checks` answers unhide_media_check calls in order (the last repeats).
// `where` tracks each file: "live", "quarantine" or "gone".
function fake(script: {
  checks: Step[];
  files?: Step;
  finish?: Step;
  unquarantineFails?: string;
  statFails?: string;
  // Runs after the finish call: a hide racing the unhide.
  afterFinish?: (where: Map<string, string>) => void;
  where?: Record<string, string>;
}) {
  const calls: string[] = [];
  const where = new Map<string, string>(Object.entries(script.where ?? { [ORIGINAL]: "quarantine", [RENDITION]: "quarantine" }));
  let checkIndex = 0;
  const client: UnhideClient = {
    rpc(fn, args) {
      calls.push(fn);
      assert.equal(args.p_media_id, ID);
      if (fn === "unhide_media_check") return Promise.resolve(script.checks[Math.min(checkIndex++, script.checks.length - 1)]);
      if (fn === "unhide_media_files") return Promise.resolve(script.files ?? FILES);
      if (fn === "finish_unhide_media") {
        if (!script.finish) throw new Error("unexpected finish call");
        assert.ok(args.p_reason === null || typeof args.p_reason === "string");
        script.afterFinish?.(where);
        return Promise.resolve(script.finish);
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    store: {
      async unquarantine(kind, id) {
        calls.push(`unquarantine:${kind}`);
        if (script.unquarantineFails === id) throw new Error("disk");
        if (where.get(id) === "quarantine") where.set(id, "live");
        return where.get(id) === "live" ? "moved" : "absent";
      },
      async quarantine(kind, id) {
        calls.push(`quarantine:${kind}`);
        if (where.get(id) === "live") where.set(id, "quarantine");
        return where.get(id) === "quarantine" ? "moved" : "absent";
      },
      async stat(_kind, id) {
        if (script.statFails === id) throw new Error("disk");
        return where.get(id) === "live" ? { size: 10 } : null;
      },
    },
  };
  return { client, calls, where };
}

test("check, move back, verify, finish, verify: the same files go live and the item is published", async () => {
  const { client, calls, where } = fake({ checks: [ok("ready")], finish: ok("unhidden") });
  assert.deepEqual(await unhideMediaFlow(client, ID, "Reviewed: false flag."), { ok: true, result: "unhidden" });
  assert.deepEqual(calls, ["unhide_media_check", "unhide_media_files", "unquarantine:original", "unquarantine:rendition", "finish_unhide_media"]);
  assert.deepEqual([...where.values()], ["live", "live"]);
});

test("refusals at the check touch nothing", async () => {
  for (const code of ["expired", "deleting", "unavailable", "files_missing", "not_found"]) {
    const { client, calls } = fake({ checks: [ok(code)] });
    assert.deepEqual(await unhideMediaFlow(client, ID), { ok: false, stage: "check", code });
    assert.deepEqual(calls, ["unhide_media_check"]);
  }
  const forbidden = fake({ checks: [{ data: null, error: { code: "42501" } }] });
  assert.deepEqual(await unhideMediaFlow(forbidden.client, ID), { ok: false, stage: "check", code: "forbidden" });
  for (const step of [{ data: null, error: { code: "XX000" } }, ok("maybe"), ok(7)]) {
    const odd = fake({ checks: [step] });
    assert.deepEqual(await unhideMediaFlow(odd.client, ID), { ok: false, stage: "check", code: "failed" });
    assert.deepEqual(odd.calls, ["unhide_media_check"]);
  }
});

test("a file list without both files, or one that cannot be trusted, changes nothing", async () => {
  const one = fake({ checks: [ok("ready")], files: ok([{ kind: "original", object_id: ORIGINAL }]) });
  assert.deepEqual(await unhideMediaFlow(one.client, ID), { ok: false, stage: "check", code: "files_missing" });
  for (const files of [{ data: null, error: { code: "XX000" } }, ok("x"), ok([{ kind: "original", object_id: "../x" }])]) {
    const bad = fake({ checks: [ok("ready")], files });
    const outcome = await unhideMediaFlow(bad.client, ID);
    assert.equal(outcome.ok, false);
    assert.ok(!bad.calls.some((call) => call.startsWith("unquarantine") || call === "finish_unhide_media"));
  }
});

test("a file in neither place: the others go back to quarantine and nothing is published", async () => {
  const { client, calls, where } = fake({ checks: [ok("ready")], finish: ok("unhidden"), where: { [ORIGINAL]: "quarantine", [RENDITION]: "gone" } });
  assert.deepEqual(await unhideMediaFlow(client, ID), { ok: false, stage: "check", code: "files_missing" });
  assert.ok(!calls.includes("finish_unhide_media"));
  assert.equal(where.get(ORIGINAL), "quarantine");
});

test("fault injection: each failing step leaves the item hidden, and a retry finishes", async () => {
  // Move fails part way (after the original went live).
  const a = fake({ checks: [ok("ready")], finish: ok("unhidden"), unquarantineFails: RENDITION });
  assert.deepEqual(await unhideMediaFlow(a.client, ID), { ok: false, stage: "restore", code: "restore_pending" });
  assert.ok(!a.calls.includes("finish_unhide_media"));
  // Disk check fails.
  const b = fake({ checks: [ok("ready")], finish: ok("unhidden"), statFails: ORIGINAL });
  assert.deepEqual(await unhideMediaFlow(b.client, ID), { ok: false, stage: "restore", code: "restore_pending" });
  assert.ok(!b.calls.includes("finish_unhide_media"));
  // The finish call errors (unknown whether it committed): files stay live, nothing re-quarantined.
  const c = fake({ checks: [ok("ready")], finish: { data: null, error: { code: "08006" } } });
  assert.deepEqual(await unhideMediaFlow(c.client, ID), { ok: false, stage: "restore", code: "restore_pending" });
  assert.deepEqual([...c.where.values()], ["live", "live"]);
  assert.ok(!c.calls.some((call) => call.startsWith("quarantine")));
  // An unexpected finish answer.
  const d = fake({ checks: [ok("ready")], finish: ok("perhaps") });
  assert.deepEqual(await unhideMediaFlow(d.client, ID), { ok: false, stage: "restore", code: "restore_pending" });

  // Retries from each of those states: the files may be half moved or all live.
  const retryHalf = fake({ checks: [ok("ready")], finish: ok("unhidden"), where: { [ORIGINAL]: "live", [RENDITION]: "quarantine" } });
  assert.deepEqual(await unhideMediaFlow(retryHalf.client, ID), { ok: true, result: "unhidden" });
  const retryLive = fake({ checks: [ok("ready")], finish: ok("unhidden"), where: { [ORIGINAL]: "live", [RENDITION]: "live" } });
  assert.deepEqual(await unhideMediaFlow(retryLive.client, ID), { ok: true, result: "unhidden" });
  // The earlier finish had committed: the retry sees a published item and only checks the files.
  const committed = fake({ checks: [ok("already_visible")], where: { [ORIGINAL]: "live", [RENDITION]: "live" } });
  assert.deepEqual(await unhideMediaFlow(committed.client, ID), { ok: true, result: "already_visible" });
  assert.ok(!committed.calls.includes("finish_unhide_media"));
});

test("the finish refuses (expired or gone meanwhile): files go back to quarantine, still hidden", async () => {
  for (const code of ["expired", "unavailable", "files_missing"]) {
    const { client, where } = fake({ checks: [ok("ready")], finish: ok(code) });
    assert.deepEqual(await unhideMediaFlow(client, ID), { ok: false, stage: "finish", code });
    assert.deepEqual([...where.values()], ["quarantine", "quarantine"]);
  }
  const forbidden = fake({ checks: [ok("ready")], finish: { data: null, error: { code: "42501" } } });
  assert.deepEqual(await unhideMediaFlow(forbidden.client, ID), { ok: false, stage: "finish", code: "forbidden" });
  assert.deepEqual([...forbidden.where.values()], ["quarantine", "quarantine"]);
});

test("two unhides at once: the second sees already_visible and leaves the files live", async () => {
  const { client, where, calls } = fake({ checks: [ok("ready"), ok("already_visible")], finish: ok("already_visible") });
  assert.deepEqual(await unhideMediaFlow(client, ID), { ok: true, result: "already_visible" });
  assert.deepEqual([...where.values()], ["live", "live"]);
  assert.ok(!calls.some((call) => call.startsWith("quarantine")));
});

test("a hide racing the unhide: a published item gets its files back; a re-hidden one keeps them quarantined", async () => {
  // The hide moved one file after our check but the item is still published.
  const published = fake({ checks: [ok("ready"), ok("already_visible")], finish: ok("unhidden"),
    afterFinish: (where) => where.set(RENDITION, "quarantine") });
  assert.deepEqual(await unhideMediaFlow(published.client, ID), { ok: true, result: "unhidden" });
  assert.deepEqual([...published.where.values()], ["live", "live"]);
  // The hide committed after our publish: its files stay in quarantine.
  const hidden = fake({ checks: [ok("ready"), ok("ready")], finish: ok("unhidden"),
    afterFinish: (where) => where.set(RENDITION, "quarantine") });
  assert.deepEqual(await unhideMediaFlow(hidden.client, ID), { ok: true, result: "unhidden" });
  assert.deepEqual([...hidden.where.values()], ["quarantine", "quarantine"]);
  // The repair cannot reach the database: pending, nothing claimed.
  const unknown = fake({ checks: [ok("ready"), { data: null, error: { code: "08006" } }], finish: ok("unhidden"),
    afterFinish: (where) => where.set(RENDITION, "quarantine") });
  assert.deepEqual(await unhideMediaFlow(unknown.client, ID), { ok: false, stage: "restore", code: "restore_pending" });
});

test("an already visible item whose file was left in quarantine is repaired", async () => {
  const { client, where } = fake({ checks: [ok("already_visible")], where: { [ORIGINAL]: "live", [RENDITION]: "quarantine" } });
  assert.deepEqual(await unhideMediaFlow(client, ID), { ok: true, result: "already_visible" });
  assert.deepEqual([...where.values()], ["live", "live"]);
  const broken = fake({ checks: [ok("already_visible")], where: { [ORIGINAL]: "live", [RENDITION]: "gone" } });
  assert.deepEqual(await unhideMediaFlow(broken.client, ID), { ok: false, stage: "restore", code: "restore_pending" });
});

test("Phase 2 (Reviewer M1): an owner delete that started meanwhile: nothing goes back to quarantine", async () => {
  // The finish refuses because the item is being deleted: the delete flow removes both places, so the
  // files are not moved into quarantine where a delete that already ran would never look again.
  const refused = fake({ checks: [ok("ready")], finish: ok("deleting") });
  assert.deepEqual(await unhideMediaFlow(refused.client, ID), { ok: false, stage: "finish", code: "deleting" });
  assert.ok(!refused.calls.some((call) => call.startsWith("quarantine")));
  // The delete already removed a file before it could move: reported as deleting, nothing re-quarantined.
  const removed = fake({ checks: [ok("ready"), ok("deleting")], where: { [ORIGINAL]: "quarantine", [RENDITION]: "gone" } });
  assert.deepEqual(await unhideMediaFlow(removed.client, ID), { ok: false, stage: "check", code: "deleting" });
  assert.ok(!removed.calls.some((call) => call.startsWith("quarantine")));
  assert.ok(!removed.calls.includes("finish_unhide_media"));
});

test("Phase 2 (stress finding): a repair that hands files back to quarantine looks again and restores them if published meanwhile", async () => {
  // Our publish, then a hide moved a file, then (after the repair saw "ready") a third unhide published
  // the item again: the files the repair put in quarantine come back live.
  const raced = fake({ checks: [ok("ready"), ok("ready"), ok("already_visible")], finish: ok("unhidden"),
    afterFinish: (where) => where.set(RENDITION, "quarantine") });
  assert.deepEqual(await unhideMediaFlow(raced.client, ID), { ok: true, result: "unhidden" });
  assert.deepEqual([...raced.where.values()], ["live", "live"]);
  const quarantined = raced.calls.filter((call) => call.startsWith("quarantine")).length;
  assert.equal(quarantined, 2, "handed back once, then restored");
  // An item flipping on every look: the repair gives up as pending after its rounds, never claiming success.
  const flipping = fake({ checks: [ok("ready"), ...Array.from({ length: 8 }, (_, i) => ok(i % 2 === 0 ? "ready" : "already_visible"))],
    finish: ok("unhidden"), afterFinish: (where) => where.set(RENDITION, "quarantine") });
  assert.deepEqual(await unhideMediaFlow(flipping.client, ID), { ok: false, stage: "restore", code: "restore_pending" });
});
