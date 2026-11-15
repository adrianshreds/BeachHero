import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

// Execute the production upload pipeline; only browser decoding and I/O are synthetic.
async function harness(duration, outcome = "metadata") {
  if (arguments.length === 0) duration = 20;
  const calls = { prepare: 0, upload: 0, finalize: 0, publish: 0, probe: 0, revoke: 0, release: 0 };
  const context = vm.createContext({
    console, Number, Promise,
    setTimeout: outcome === "timeout" ? callback => { queueMicrotask(callback); return 1; } : setTimeout,
    clearTimeout: outcome === "timeout" ? () => {} : clearTimeout,
    URL: { createObjectURL: () => "blob:synthetic", revokeObjectURL: () => calls.revoke++ },
    document: { createElement() {
      calls.probe++;
      const video = {
        duration,
        removeAttribute() { calls.release++; },
        load() {},
        set src(value) { if (outcome !== "timeout") queueMicrotask(() => outcome === "error" ? video.onerror?.() : video.onloadedmetadata?.()); },
      };
      return video;
    } },
  });
  const actions = {
    prepareMediaUploadAction: async () => { calls.prepare++; return { ok: true, mediaId: "saved", storagePath: "owner/file" }; },
    finalizeMediaUploadAction: async () => { calls.finalize++; return { ok: true }; },
    markMediaUploadFailedAction: async () => {},
    requestMediaPublicationAction: async () => { calls.publish++; return { ok: true }; },
  };
  const cache = new Map();
  async function load(path) {
    if (cache.has(path)) return cache.get(path);
    const mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL("../src/" + path, import.meta.url), "utf8")), { context });
    cache.set(path, mod);
    await mod.link(async name => {
      if (name === "@/lib/media/upload-rules") return load("lib/media/upload-rules.ts");
      const values = name === "@/app/actions/studio" ? actions : name === "@/lib/supabase/client" ? {
        createClient: () => ({ storage: { from: () => ({ upload: async () => { calls.upload++; return { error: null }; } }) } }),
      } : null;
      assert.ok(values, "unexpected dependency " + name);
      return new vm.SyntheticModule(Object.keys(values), function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
      }, { context });
    });
    return mod;
  }
  const client = await load("lib/media/upload-client.ts"); await client.evaluate();
  const queue = await load("lib/media/bulk-queue.ts"); await queue.evaluate();
  return { calls, upload: client.namespace.uploadPrivateMediaFile, queue: queue.namespace.runBulkUploadJobs };
}
const input = { file: { name: "clip.mp4", type: "video/mp4", size: 100, duration: 1 }, beachId: "beach", captureLocalDate: "2026-11-13", captureTakenLocal: "09:00" };
test("exactly 20 seconds uploads; explicit publication remains separate", async () => {
  const h = await harness(); assert.equal((await h.upload(input)).ok, true);
  assert.equal(h.calls.upload, 1); assert.equal(h.calls.publish, 0);
  assert.equal(h.calls.revoke, 1); assert.equal(h.calls.release, 1);
});
for (const duration of [20.001, 0, -1, NaN, Infinity, undefined, null]) {
  test("rejects decoded duration " + String(duration) + " before reservation or bytes", async () => {
    const h = await harness(duration);
    const result = await h.upload(input);
    assert.equal(result.ok, false);
    if (duration === 20.001) {
      assert.equal(result.message, "Videos must be 20 seconds or less. Trim this clip before uploading; BeachHero does not trim videos automatically.");
    } else {
      assert.match(result.message, /duration/i);
    }
    assert.equal(h.calls.prepare, 0); assert.equal(h.calls.upload, 0); assert.equal(h.calls.finalize, 0);
    assert.equal(h.calls.revoke, 1);
  });
}
test("unreadable video fails closed and releases browser resources", async () => {
  const h = await harness(10, "error"); const result = await h.upload(input);
  assert.equal(result.ok, false);
  assert.match(result.message, /browser may not support its encoding/i);
  assert.match(result.message, /file may be damaged/i);
  assert.match(result.message, /does not guarantee compatibility/i);
  assert.equal(h.calls.prepare, 0); assert.equal(h.calls.revoke, 1); assert.equal(h.calls.release, 1);
});
test("metadata timeout fails closed without retaining an object URL", async () => {
  const h = await harness(20, "timeout"); assert.equal((await h.upload(input)).ok, false);
  assert.equal(h.calls.prepare, 0); assert.equal(h.calls.revoke, 1); assert.equal(h.calls.release, 1);
});
test("spoofed File duration does not override browser decoded duration", async () => {
  const h = await harness(21); assert.equal((await h.upload(input)).ok, false);
  assert.equal(h.calls.upload, 0);
});
test("photos bypass video decoding; the 50 MiB limit is unchanged", async () => {
  const h = await harness(21);
  assert.equal((await h.upload({ ...input, file: { ...input.file, type: "image/jpeg" } })).ok, true);
  assert.equal(h.calls.probe, 0);
  assert.equal((await h.upload({ ...input, file: { ...input.file, size: 52_428_801 } })).ok, false);
  assert.equal(h.calls.upload, 1);
});
test("saved-ID publication retry never re-reads or reuploads a file", async () => {
  const h = await harness(21); assert.equal((await h.upload({ ...input, savedMediaId: "saved", submitForPublic: true })).ok, true);
  assert.equal(h.calls.probe, 0); assert.equal(h.calls.prepare, 0); assert.equal(h.calls.upload, 0); assert.equal(h.calls.publish, 1);
});
test("mixed bulk isolates invalid video and retains successful photo and video results", async () => {
  const good = await harness(20), bad = await harness(21);
  const results = new Map(); let settled = 0;
  await good.queue({
    jobs: [{ id: "photo" }, { id: "long" }, { id: "short" }], concurrency: 2,
    upload: job => job.id === "long" ? bad.upload(input) : good.upload({ ...input, file: { ...input.file, type: job.id === "photo" ? "image/jpeg" : "video/mp4" } }),
    onItemResult: (job, result) => results.set(job.id, result), onSettled: () => settled++,
  });
  assert.equal(results.get("photo").ok, true); assert.equal(results.get("short").ok, true);
  assert.equal(results.get("long").ok, false); assert.equal(good.calls.upload, 2); assert.equal(bad.calls.upload, 0); assert.equal(settled, 1);
});
