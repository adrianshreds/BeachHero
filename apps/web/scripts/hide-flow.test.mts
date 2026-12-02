import assert from "node:assert/strict";
import { test } from "node:test";
import { hideMediaFlow, revokeHiddenMediaLinks, type HideClient } from "../src/lib/media/hide.ts";

type Step = { data: unknown; error: { code?: string; message?: string } | null };

function fakeClient(script: { hide?: Step; pending?: Step; move?: Step; finish?: Step }) {
  const calls: string[] = [];
  const client: HideClient = {
    rpc(fn, args) {
      calls.push(fn);
      if (fn === "hide_media") {
        assert.equal(typeof args.p_reason, "string");
        if (!script.hide) throw new Error("unexpected hide call");
        return Promise.resolve(script.hide);
      }
      if (fn === "hidden_media_relocation") return Promise.resolve(script.pending ?? { data: [], error: null });
      if (fn === "finish_hidden_media_relocation") {
        if (!script.finish) throw new Error("unexpected finish call");
        return Promise.resolve(script.finish);
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, "media");
        return {
          move(from, to) {
            calls.push(`move:${from}->${to}`);
            return Promise.resolve(script.move ?? { data: { message: "ok" }, error: null });
          },
        };
      },
    },
  };
  return { client, calls };
}

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FROM = `11111111-1111-4111-8111-111111111111/${ID}.jpg`;
const TO = `11111111-1111-4111-8111-111111111111/${ID}.hidden.jpg`;
const PENDING: Step = { data: [{ from_path: FROM, to_path: TO }], error: null };

test("hide, move the bytes, confirm: only then complete", async () => {
  const { client, calls } = fakeClient({
    hide: { data: "hidden", error: null },
    pending: PENDING,
    finish: { data: "revoked", error: null },
  });
  assert.deepEqual(await hideMediaFlow(client, ID, "Synthetic"), { ok: true, result: "hidden" });
  assert.deepEqual(calls, ["hide_media", "hidden_media_relocation", `move:${FROM}->${TO}`, "finish_hidden_media_relocation"]);
});

test("a failed move is never reported as a complete hide", async () => {
  const { client } = fakeClient({
    hide: { data: "hidden", error: null },
    pending: PENDING,
    move: { data: null, error: { message: "network" } },
    finish: { data: null, error: { code: "55000", message: "the file is still at its old path" } },
  });
  assert.deepEqual(await hideMediaFlow(client, ID, "Synthetic"), { ok: false, stage: "revoke", code: "revoke_pending" });
});

test("a move that landed but was not confirmed is completed by the retry", async () => {
  // The move error is ignored; the database is the judge.
  const { client } = fakeClient({
    pending: PENDING,
    move: { data: null, error: { message: "Object not found" } },
    finish: { data: "revoked", error: null },
  });
  assert.deepEqual(await revokeHiddenMediaLinks(client, ID), { ok: true });
});

test("already complete: no move, still confirmed", async () => {
  const { client, calls } = fakeClient({
    hide: { data: "already_hidden", error: null },
    finish: { data: "already_revoked", error: null },
  });
  assert.deepEqual(await hideMediaFlow(client, ID, "Synthetic"), { ok: true, result: "already_hidden" });
  assert.ok(!calls.some((c) => c.startsWith("move")));
});

test("non-moderator: refused before any Storage call", async () => {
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
