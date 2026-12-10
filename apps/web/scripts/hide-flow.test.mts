import assert from "node:assert/strict";
import { test } from "node:test";
import { hideMediaFlow, revokeHiddenMediaLinks, type HideClient } from "../src/lib/media/hide.ts";

type Step = { data: unknown; error: { code?: string; message?: string } | null };
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORIGINAL = "11111111-1111-4111-8111-111111111111";
const RENDITION = "22222222-2222-4222-8222-222222222222";
const PENDING: Step = { data: [{ kind: "original", object_id: ORIGINAL }, { kind: "rendition", object_id: RENDITION }], error: null };

function fakeClient(script: { hide?: Step; pending?: Step; moveFails?: boolean; finish?: Step }) {
  const calls: string[] = [];
  const client: HideClient = {
    rpc(fn, args) {
      calls.push(fn);
      if (fn === "hide_media") {
        assert.equal(typeof args.p_reason, "string");
        if (!script.hide) throw new Error("unexpected hide call");
        return Promise.resolve(script.hide);
      }
      if (fn === "hidden_media_files") return Promise.resolve(script.pending ?? { data: [], error: null });
      if (fn === "unhide_media_check") return Promise.resolve({ data: "unavailable", error: null });
      if (fn === "finish_hidden_media_relocation") {
        if (!script.finish) throw new Error("unexpected finish call");
        return Promise.resolve(script.finish);
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    store: {
      async quarantine(kind, id) {
        calls.push(`quarantine:${kind}:${id}`);
        if (script.moveFails) throw new Error("disk");
        return "moved";
      },
      async unquarantine(kind, id) {
        calls.push(`unquarantine:${kind}:${id}`);
        return "moved";
      },
    },
  };
  return { client, calls };
}

test("hide, quarantine every file, confirm: only then complete", async () => {
  const { client, calls } = fakeClient({ hide: { data: "hidden", error: null }, pending: PENDING, finish: { data: "revoked", error: null } });
  assert.deepEqual(await hideMediaFlow(client, ID, "Synthetic"), { ok: true, result: "hidden" });
  assert.deepEqual(calls, ["hide_media", "hidden_media_files", `quarantine:original:${ORIGINAL}`,
    `quarantine:rendition:${RENDITION}`, "finish_hidden_media_relocation"]);
});

test("a failed move is never reported as a complete hide and is never confirmed", async () => {
  const { client, calls } = fakeClient({ hide: { data: "hidden", error: null }, pending: PENDING, moveFails: true,
    finish: { data: "revoked", error: null } });
  assert.deepEqual(await hideMediaFlow(client, ID, "Synthetic"), { ok: false, stage: "revoke", code: "revoke_pending" });
  assert.ok(!calls.includes("finish_hidden_media_relocation"));
});

test("a retry completes a hide whose move had landed earlier", async () => {
  const { client } = fakeClient({ pending: PENDING, finish: { data: "already_revoked", error: null } });
  assert.deepEqual(await revokeHiddenMediaLinks(client, ID), { ok: true });
});

test("a file list that cannot be trusted moves nothing and stays pending", async () => {
  for (const pending of [{ data: null, error: { code: "XX000" } }, { data: "x", error: null },
    { data: [{ kind: "original", object_id: "../x" }], error: null }]) {
    const { client, calls } = fakeClient({ pending, finish: { data: "revoked", error: null } });
    assert.deepEqual(await revokeHiddenMediaLinks(client, ID), { ok: false, stage: "revoke", code: "revoke_pending" });
    assert.ok(!calls.some((c) => c.startsWith("quarantine") || c === "finish_hidden_media_relocation"));
  }
});

test("already complete: nothing to move, still confirmed", async () => {
  const { client, calls } = fakeClient({ hide: { data: "already_hidden", error: null }, finish: { data: "already_revoked", error: null } });
  assert.deepEqual(await hideMediaFlow(client, ID, "Synthetic"), { ok: true, result: "already_hidden" });
  assert.ok(!calls.some((c) => c.startsWith("quarantine")));
});

test("non-moderator: refused before any file is touched", async () => {
  const { client, calls } = fakeClient({ hide: { data: null, error: { code: "42501" } } });
  assert.deepEqual(await hideMediaFlow(client, ID, "Synthetic"), { ok: false, stage: "hide", code: "forbidden" });
  assert.deepEqual(calls, ["hide_media"]);
});

test("unexpected hide or finish results are failures", async () => {
  const a = fakeClient({ hide: { data: "something", error: null } });
  assert.deepEqual(await hideMediaFlow(a.client, ID, "Synthetic"), { ok: false, stage: "hide", code: "failed" });
  const b = fakeClient({ hide: { data: "hidden", error: null }, pending: PENDING, finish: { data: "maybe", error: null } });
  assert.equal((await hideMediaFlow(b.client, ID, "Synthetic")).ok, false);
});

test("retry never calls hide_media, so it cannot hide published media", async () => {
  const { client, calls } = fakeClient({ finish: { data: null, error: { code: "22023", message: "media is not hidden" } } });
  assert.deepEqual(await revokeHiddenMediaLinks(client, ID), { ok: false, stage: "revoke", code: "revoke_pending" });
  assert.ok(!calls.includes("hide_media"));
});

test("HERO-33: unhidden while the files moved: the files go back live and the hide reports failed", async () => {
  const calls: string[] = [];
  const client: HideClient = {
    rpc(fn) {
      calls.push(fn);
      if (fn === "hidden_media_files") return Promise.resolve(PENDING);
      if (fn === "finish_hidden_media_relocation") return Promise.resolve({ data: null, error: { code: "22023", message: "media is not hidden" } });
      if (fn === "unhide_media_check") return Promise.resolve({ data: "already_visible", error: null });
      throw new Error(`unexpected rpc ${fn}`);
    },
    store: {
      async quarantine(kind) { calls.push(`quarantine:${kind}`); return "moved"; },
      async unquarantine(kind) { calls.push(`unquarantine:${kind}`); return "moved"; },
    },
  };
  assert.deepEqual(await revokeHiddenMediaLinks(client, ID), { ok: false, stage: "revoke", code: "failed" });
  assert.deepEqual(calls, ["hidden_media_files", "quarantine:original", "quarantine:rendition", "finish_hidden_media_relocation",
    "unhide_media_check", "unquarantine:original", "unquarantine:rendition"]);
});

test("HERO-33: a 22023 for any other reason moves nothing back and stays pending", async () => {
  for (const state of [{ data: "deleting", error: null }, { data: null, error: { code: "42501" } }, { data: "ready", error: null }]) {
    const calls: string[] = [];
    const client: HideClient = {
      rpc(fn) {
        calls.push(fn);
        if (fn === "hidden_media_files") return Promise.resolve(PENDING);
        if (fn === "finish_hidden_media_relocation") return Promise.resolve({ data: null, error: { code: "22023" } });
        if (fn === "unhide_media_check") return Promise.resolve(state);
        throw new Error(`unexpected rpc ${fn}`);
      },
      store: {
        async quarantine() { return "moved"; },
        async unquarantine() { calls.push("unquarantine"); return "moved"; },
      },
    };
    assert.deepEqual(await revokeHiddenMediaLinks(client, ID), { ok: false, stage: "revoke", code: "revoke_pending" });
    assert.ok(!calls.includes("unquarantine"));
  }
});
