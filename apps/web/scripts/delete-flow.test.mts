import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteMediaFlow, DELETE_RETRY, type DeleteClient } from "../src/lib/media/delete.ts";

type Step = { data: unknown; error: { code?: string; message?: string } | null };

function fakeClient(script: { begin: Step; rendition?: Step; remove?: Step; finish?: Step[] }) {
  const calls: string[] = [];
  const finishes = [...(script.finish ?? [])];
  const client: DeleteClient = {
    rpc(fn, args) {
      calls.push(`${fn}:${String(args.p_media_id)}`);
      if (fn === "begin_media_deletion") return Promise.resolve(script.begin);
      if (fn === "media_rendition_for_deletion") return Promise.resolve(script.rendition ?? { data: null, error: null });
      if (fn === "finish_media_deletion") {
        const next = finishes.shift();
        if (!next) throw new Error("unexpected finish call");
        return Promise.resolve(next);
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, "media");
        return {
          remove(paths) {
            calls.push(`remove:${paths.join(",")}`);
            return Promise.resolve(script.remove ?? { data: [], error: null });
          },
        };
      },
    },
  };
  return { client, calls };
}

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PATH = `11111111-1111-4111-8111-111111111111/${ID}.jpg`;

test("happy path: begin, remove the stored path, finish", async () => {
  const { client, calls } = fakeClient({
    begin: { data: PATH, error: null },
    remove: { data: [{ name: PATH }], error: null },
    finish: [{ data: "deleted", error: null }],
  });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: true, result: "deleted" });
  assert.deepEqual(calls, [`begin_media_deletion:${ID}`, `media_rendition_for_deletion:${ID}`, `remove:${PATH}`, `finish_media_deletion:${ID}`]);
});

test("storage failure never reports success and never finishes", async () => {
  const { client, calls } = fakeClient({
    begin: { data: PATH, error: null },
    remove: { data: null, error: { message: "network" } },
  });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "storage", error: DELETE_RETRY });
  assert.ok(!calls.some((c) => c.startsWith("finish")));
});

test("finish refusing (bytes still there) is a failure with a retry message", async () => {
  const { client } = fakeClient({
    begin: { data: PATH, error: null },
    remove: { data: [], error: null },
    finish: [{ data: null, error: { code: "55000", message: "the stored file still exists" } }],
  });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "finish", error: DELETE_RETRY });
});

test("unexpected finish result is not treated as success", async () => {
  const { client } = fakeClient({
    begin: { data: PATH, error: null },
    finish: [{ data: "something else", error: null }],
  });
  const out = await deleteMediaFlow(client, ID);
  assert.equal(out.ok, false);
});

test("retry after an earlier attempt already finished reports already_deleted", async () => {
  const { client, calls } = fakeClient({
    begin: { data: null, error: { code: "P0002" } },
    finish: [{ data: "already_deleted", error: null }],
  });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: true, result: "already_deleted" });
  assert.ok(!calls.some((c) => c.startsWith("remove")));
});

test("someone else's media: refused, nothing removed", async () => {
  const { client, calls } = fakeClient({
    begin: { data: null, error: { code: "P0002" } },
    finish: [{ data: null, error: { code: "P0002" } }],
  });
  assert.deepEqual(await deleteMediaFlow(client, ID), { ok: false, stage: "begin", error: "deleteRefused" });
  assert.ok(!calls.some((c) => c.startsWith("remove")));
});

test("begin failing for another reason stops before Storage", async () => {
  const { client, calls } = fakeClient({ begin: { data: null, error: { code: "08006" } } });
  const out = await deleteMediaFlow(client, ID);
  assert.equal(out.ok, false);
  assert.ok(!calls.some((c) => c.startsWith("remove")));
});

test("removes the tracked rendition with the original before finalizing", async () => {
  const rendition = "11111111-1111-4111-8111-111111111111/rendition-fixture.webp";
  const { client, calls } = fakeClient({
    begin: { data: PATH, error: null },
    rendition: { data: rendition, error: null },
    finish: [{ data: "deleted", error: null }],
  });
  assert.equal((await deleteMediaFlow(client, ID)).ok, true);
  assert.equal(calls[2], `remove:${PATH},${rendition}`);
});
