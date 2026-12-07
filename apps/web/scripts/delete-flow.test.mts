import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteMediaFlow, DELETE_RETRY, type DeleteClient } from "../src/lib/media/delete.ts";

type Step = { data: unknown; error: { code?: string; message?: string } | null };
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORIGINAL = "11111111-1111-4111-8111-111111111111";
const RENDITION = "22222222-2222-4222-8222-222222222222";
const FILES: Step = { data: [{ kind: "original", object_id: ORIGINAL }, { kind: "rendition", object_id: RENDITION }], error: null };

function fakeClient(script: { begin: Step; files?: Step; confirm?: Step[]; removeFails?: string; finish?: Step[] }) {
  const calls: string[] = [];
  const confirms = [...(script.confirm ?? [])];
  const finishes = [...(script.finish ?? [])];
  const client: DeleteClient = {
    rpc(fn, args) {
      calls.push(fn === "confirm_media_file_removed" ? `${fn}:${String(args.p_object_id)}` : `${fn}:${String(args.p_media_id)}`);
      if (fn === "begin_media_deletion") return Promise.resolve(script.begin);
      if (fn === "media_files_for_deletion") return Promise.resolve(script.files ?? { data: [], error: null });
      if (fn === "confirm_media_file_removed") return Promise.resolve(confirms.shift() ?? { data: "removed", error: null });
      if (fn === "finish_media_deletion") {
        const next = finishes.shift();
        if (!next) throw new Error("unexpected finish call");
        return Promise.resolve(next);
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    store: {
      async remove(kind, id) {
        calls.push(`remove:${kind}:${id}`);
        if (script.removeFails === id) throw new Error("disk");
        return "removed";
      },
    },
  };
  return { client, calls };
}

test("happy path: begin, list, remove and confirm each file, finish", async () => {
  const { client, calls } = fakeClient({ begin: { data: "ok", error: null }, files: FILES, finish: [{ data: "deleted", error: null }] });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: true, result: "deleted" });
  assert.deepEqual(calls, [`begin_media_deletion:${ID}`, `media_files_for_deletion:${ID}`,
    `remove:original:${ORIGINAL}`, `confirm_media_file_removed:${ORIGINAL}`,
    `remove:rendition:${RENDITION}`, `confirm_media_file_removed:${RENDITION}`, `finish_media_deletion:${ID}`]);
});

test("a disk failure never reports success, never confirms and never finishes", async () => {
  const { client, calls } = fakeClient({ begin: { data: "ok", error: null }, files: FILES, removeFails: ORIGINAL });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "storage", error: DELETE_RETRY });
  assert.ok(!calls.some((c) => c.startsWith("confirm") || c.startsWith("finish")));
});

test("a failed second file stops there and a retry removes it again safely", async () => {
  const first = fakeClient({ begin: { data: "ok", error: null }, files: FILES, removeFails: RENDITION });
  assert.deepEqual(await deleteMediaFlow(first.client, ID), { ok: false, stage: "storage", error: DELETE_RETRY });
  assert.ok(first.calls.includes(`confirm_media_file_removed:${ORIGINAL}`));
  assert.ok(!first.calls.some((c) => c.startsWith("finish")));
  const retry = fakeClient({ begin: { data: "ok", error: null }, files: FILES, finish: [{ data: "deleted", error: null }] });
  assert.equal((await deleteMediaFlow(retry.client, ID)).ok, true);
});

test("an unconfirmed removal or an unexpected confirmation is a retry, not a success", async () => {
  for (const confirm of [{ data: null, error: { code: "42501" } }, { data: "maybe", error: null }]) {
    const { client, calls } = fakeClient({ begin: { data: "ok", error: null }, files: FILES, confirm: [confirm] });
    assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "storage", error: DELETE_RETRY });
    assert.ok(!calls.some((c) => c.startsWith("finish")));
  }
});

test("a file list that cannot be trusted removes nothing", async () => {
  const bad: Step[] = [
    { data: null, error: { code: "XX000" } },
    { data: "not rows", error: null },
    { data: [{ kind: "original", object_id: "../../etc/passwd" }], error: null },
    { data: [{ kind: "elsewhere", object_id: ORIGINAL }], error: null },
  ];
  for (const files of bad) {
    const { client, calls } = fakeClient({ begin: { data: "ok", error: null }, files });
    assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "storage", error: DELETE_RETRY });
    assert.ok(!calls.some((c) => c.startsWith("remove") || c.startsWith("finish")));
  }
});

test("finish refusing (a file row remains) is a failure with a retry message", async () => {
  const { client } = fakeClient({ begin: { data: "ok", error: null }, files: FILES,
    finish: [{ data: null, error: { code: "55000", message: "a stored file remains" } }] });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "finish", error: DELETE_RETRY });
});

test("unexpected finish result is not treated as success", async () => {
  const { client } = fakeClient({ begin: { data: "ok", error: null }, finish: [{ data: "something else", error: null }] });
  assert.equal((await deleteMediaFlow(client, ID)).ok, false);
});

test("retry after an earlier attempt already finished reports already_deleted", async () => {
  const { client, calls } = fakeClient({ begin: { data: null, error: { code: "P0002" } }, finish: [{ data: "already_deleted", error: null }] });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: true, result: "already_deleted" });
  assert.ok(!calls.some((c) => c.startsWith("remove")));
});

test("someone else's media: refused, nothing removed", async () => {
  const { client, calls } = fakeClient({ begin: { data: null, error: { code: "P0002" } }, finish: [{ data: null, error: { code: "P0002" } }] });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "begin", error: "deleteRefused" });
  assert.ok(!calls.some((c) => c.startsWith("remove")));
});

test("begin failing for another reason stops before any file is touched", async () => {
  const { client, calls } = fakeClient({ begin: { data: null, error: { code: "08006" } } });
  assert.equal((await deleteMediaFlow(client, ID)).ok, false);
  assert.ok(!calls.some((c) => c.startsWith("remove")));
});
