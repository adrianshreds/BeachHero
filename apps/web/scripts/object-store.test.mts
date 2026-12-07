import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileObject } from "../src/lib/media/storage-object.ts";
import { deliverObject } from "../src/lib/media/stream-delivery.ts";
import { createTransferLimiter } from "../src/lib/media/transfer-limiter.ts";
import { deleteMediaFlow } from "../src/lib/media/delete.ts";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import {
  assertPrivateRoot, createObjectStore, ObjectExists, ObjectSizeMismatch, ObjectTooLarge, type ObjectStore,
} from "../src/lib/storage/object-store.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "bh-store-"));
  return { root, store: createObjectStore(root), done: () => rmSync(root, { recursive: true, force: true }) };
}
const bodyOf = (bytes: Uint8Array) => new Response(bytes).body!;
const sha = (bytes: Uint8Array) => `"${createHash("sha256").update(bytes).digest("hex")}"`;
const DATA = Buffer.from(Array.from({ length: 1000 }, (_, index) => index % 251));
const everyFile = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? everyFile(join(dir, entry.name)) : [join(dir, entry.name)]);
async function text(response: Response) { return Buffer.from(await response.arrayBuffer()); }

test("put stores the bytes with a strong sha-256 tag, private modes, and refuses to replace", async () => {
  const { root, store, done } = fixture();
  try {
    const id = randomUUID();
    const stored = await store.put("original", id, bodyOf(DATA), { maxBytes: 5000, expectedSize: DATA.length });
    assert.deepEqual(stored, { id, size: 1000, etag: sha(DATA) });
    const [file] = everyFile(join(root, "originals"));
    assert.equal(file, join(root, "originals", id.slice(0, 2), id));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(join(root, "originals", id.slice(0, 2))).mode & 0o077, 0);
    assert.deepEqual(await store.stat("original", id), { size: 1000 });
    assert.equal(await store.stat("rendition", id), null);
    await assert.rejects(store.put("original", id, bodyOf(Buffer.from("other")), { maxBytes: 5000 }), ObjectExists);
    assert.deepEqual(await store.readAll("original", id, { size: 1000, etag: stored.etag }, new AbortController().signal), DATA);
    assert.deepEqual(readdirSync(join(root, "tmp")), [], "no temp file is left behind");
  } finally { done(); }
});

test("put refuses too many, too few or the wrong number of bytes and leaves nothing", async () => {
  const { root, store, done } = fixture();
  try {
    await assert.rejects(store.put("original", randomUUID(), bodyOf(DATA), { maxBytes: 999 }), ObjectTooLarge);
    await assert.rejects(store.put("original", randomUUID(), bodyOf(DATA), { maxBytes: 5000, expectedSize: 999 }), ObjectSizeMismatch);
    await assert.rejects(store.put("original", randomUUID(), bodyOf(DATA), { maxBytes: 5000, expectedSize: 1001 }), ObjectSizeMismatch);
    assert.deepEqual(everyFile(root), []);
  } finally { done(); }
});

test("an aborted or failing upload leaves no file and frees the id for a retry", async () => {
  const { root, store, done } = fixture();
  try {
    const id = randomUUID();
    const controller = new AbortController();
    const slow = new ReadableStream<Uint8Array>({
      async pull(stream) {
        stream.enqueue(DATA.subarray(0, 100));
        controller.abort(new Error("client left"));
      },
    });
    await assert.rejects(store.put("original", id, slow, { maxBytes: 5000, signal: controller.signal }), /client left/);
    const broken = new ReadableStream<Uint8Array>({ pull() { throw new Error("socket reset"); } });
    await assert.rejects(store.put("original", id, broken, { maxBytes: 5000 }), /socket reset/);
    assert.deepEqual(everyFile(root), []);
    assert.equal((await store.put("original", id, bodyOf(DATA), { maxBytes: 5000 })).size, 1000);
  } finally { done(); }
});

test("a 150,000,000 byte limit accepts that size and refuses one byte more", async () => {
  const { store, done } = fixture();
  try {
    const stream = (bytes: number) => {
      const chunk = new Uint8Array(1_000_000);
      let sent = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= bytes) return controller.close();
          const take = Math.min(chunk.length, bytes - sent);
          sent += take;
          controller.enqueue(take === chunk.length ? chunk : chunk.subarray(0, take));
        },
      });
    };
    const ok = randomUUID();
    assert.equal((await store.put("original", ok, stream(150_000_000), { maxBytes: 150_000_000, expectedSize: 150_000_000 })).size, 150_000_000);
    const range = await store.open("original", ok, { size: 150_000_000 }, { start: 149_999_990, end: 149_999_999 }, new AbortController().signal);
    assert.equal(range.status, 206);
    assert.equal((await text(range)).length, 10);
    await store.remove("original", ok);
    await assert.rejects(store.put("original", randomUUID(), stream(150_000_001), { maxBytes: 150_000_000 }), ObjectTooLarge);
  } finally { done(); }
});

test("open answers whole, partial and suffix reads with exact headers and bytes", async () => {
  const { store, done } = fixture();
  try {
    const id = randomUUID();
    const { etag } = await store.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
    const signal = new AbortController().signal;
    const expect = { size: 1000, etag, contentType: "video/mp4" };
    const whole = await store.open("rendition", id, expect, null, signal);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get("content-length"), "1000");
    assert.equal(whole.headers.get("etag"), etag);
    assert.equal(whole.headers.get("content-type"), "video/mp4");
    assert.equal(whole.headers.get("content-range"), null);
    assert.deepEqual(await text(whole), DATA);
    const part = await store.open("rendition", id, expect, { start: 10, end: 19 }, signal);
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 10-19/1000");
    assert.equal(part.headers.get("content-length"), "10");
    assert.deepEqual(await text(part), DATA.subarray(10, 20));
    const last = await store.open("rendition", id, expect, { start: 999, end: 999 }, signal);
    assert.deepEqual(await text(last), DATA.subarray(999));
    assert.equal((await store.open("rendition", id, expect, { start: 990, end: 1000 }, signal)).status, 416);
    assert.equal((await store.open("rendition", id, { size: 1000 }, null, signal)).headers.get("etag"), null);
  } finally { done(); }
});

test("open fails closed: missing, wrong size, a link, a bad id or another kind", async () => {
  const { root, store, done } = fixture();
  try {
    const id = randomUUID();
    await store.put("original", id, bodyOf(DATA), { maxBytes: 5000 });
    const signal = new AbortController().signal;
    assert.equal((await store.open("original", randomUUID(), { size: 1000 }, null, signal)).status, 404);
    assert.equal((await store.open("original", id, { size: 999 }, null, signal)).status, 404);
    assert.equal((await store.open("rendition", id, { size: 1000 }, null, signal)).status, 404);
    assert.equal(await store.readAll("original", id, { size: 999 }, signal), null);
    assert.equal(await store.readAll("original", id, { size: 1000, etag: '"wrong"' }, signal), null);
    for (const bad of ["../../etc/passwd", "x", "", `${id}/../${id}`, `${id}\0`]) {
      await assert.rejects(store.open("original", bad, { size: 1 }, null, signal), TypeError);
      await assert.rejects(store.put("original", bad, bodyOf(DATA), { maxBytes: 5000 }), TypeError);
      await assert.rejects(store.remove("original", bad), TypeError);
    }
    // A planted link is never followed.
    const target = join(root, "secret");
    writeFileSync(target, DATA);
    const other = randomUUID();
    mkdirSync(join(root, "originals", other.slice(0, 2)), { recursive: true });
    symlinkSync(target, join(root, "originals", other.slice(0, 2), other));
    assert.equal((await store.open("original", other, { size: 1000 }, null, signal)).status, 404);
    assert.equal(await store.stat("original", other), null);
  } finally { done(); }
});

test("a read stops when its signal aborts and closes the file", async () => {
  const { store, done } = fixture();
  try {
    const id = randomUUID();
    const big = Buffer.alloc(3_000_000, 7);
    await store.put("rendition", id, bodyOf(big), { maxBytes: 5_000_000 });
    const controller = new AbortController();
    const response = await store.open("rendition", id, { size: big.length }, null, controller.signal);
    const reader = response.body!.getReader();
    assert.ok((await reader.read()).value);
    controller.abort(new Error("gone"));
    await assert.rejects(async () => { for (;;) { const { done: end } = await reader.read(); if (end) throw new Error("ended without error"); } }, /gone/);
  } finally { done(); }
});

test("quarantine stops new opens at once; a transfer already open finishes; repeat and remove are safe", async () => {
  const { root, store, done } = fixture();
  try {
    const id = randomUUID();
    const big = Buffer.alloc(2_000_000, 9);
    await store.put("rendition", id, bodyOf(big), { maxBytes: 5_000_000 });
    const signal = new AbortController().signal;
    const inFlight = await store.open("rendition", id, { size: big.length }, null, signal);
    const reader = inFlight.body!.getReader();
    const first = await reader.read();
    assert.equal(await store.quarantine("rendition", id), "moved");
    assert.equal(await store.quarantine("rendition", id), "moved", "a repeat is still a success");
    assert.equal(await store.quarantine("rendition", randomUUID()), "absent");
    assert.equal((await store.open("rendition", id, { size: big.length }, null, signal)).status, 404);
    assert.equal((await store.open("rendition", id, { size: big.length }, null, signal, { quarantined: false })).status, 404);
    // A moderator's review of a hidden item asks for the quarantined file explicitly.
    const review = await store.open("rendition", id, { size: big.length }, { start: 0, end: 9 }, signal, { quarantined: true });
    assert.equal(review.status, 206);
    assert.equal((await text(review)).length, 10);
    assert.equal((await store.readAll("rendition", id, { size: big.length }, signal, { quarantined: true }))?.length, big.length);
    assert.equal(await store.readAll("rendition", id, { size: big.length }, signal), null);
    assert.deepEqual(await store.stat("rendition", id, { quarantined: true }), { size: big.length });
    assert.equal(await store.stat("rendition", id), null);
    assert.equal(await store.stat("rendition", id), null);
    assert.ok(existsSync(join(root, "quarantine", "rendition", id)));
    let received = first.value!.length;
    for (;;) { const { value, done: end } = await reader.read(); if (end) break; received += value.length; }
    assert.equal(received, big.length, "the open transfer completes; the deadline in stream-delivery bounds it");
    assert.equal(await store.remove("rendition", id), "removed");
    assert.equal(await store.remove("rendition", id), "absent");
    assert.ok(!existsSync(join(root, "quarantine", "rendition", id)));
  } finally { done(); }
});

test("sweep removes stale temp files and unknown old files, and keeps known, fresh and foreign ones", async () => {
  const { root, store, done } = fixture();
  try {
    const known = randomUUID();
    const orphan = randomUUID();
    const fresh = randomUUID();
    for (const id of [known, orphan, fresh]) await store.put("original", id, bodyOf(DATA), { maxBytes: 5000 });
    const hourAgo = new Date(Date.now() - 3_600_000 * 2);
    for (const id of [known, orphan]) utimesSync(join(root, "originals", id.slice(0, 2), id), hourAgo, hourAgo);
    writeFileSync(join(root, "tmp", "partial"), "x");
    utimesSync(join(root, "tmp", "partial"), hourAgo, hourAgo);
    writeFileSync(join(root, "tmp", "active"), "x");
    writeFileSync(join(root, "originals", known.slice(0, 2), "notes.txt"), "keep");
    utimesSync(join(root, "originals", known.slice(0, 2), "notes.txt"), hourAgo, hourAgo);
    const knows = async (kind: string, id: string) => kind === "original" && id === known;
    assert.equal(await store.sweep(knows, 3_600_000, { dryRun: true }), 2, "a dry run counts what it would remove");
    assert.deepEqual(await store.stat("original", orphan), { size: 1000 });
    assert.ok(existsSync(join(root, "tmp", "partial")));
    const removed = await store.sweep(knows, 3_600_000);
    assert.equal(removed, 2);
    assert.equal(await store.stat("original", orphan), null);
    assert.deepEqual(await store.stat("original", known), { size: 1000 });
    assert.deepEqual(await store.stat("original", fresh), { size: 1000 });
    assert.ok(existsSync(join(root, "tmp", "active")) && !existsSync(join(root, "tmp", "partial")));
    assert.ok(existsSync(join(root, "originals", known.slice(0, 2), "notes.txt")));
  } finally { done(); }
});

test("the shared delivery path serves ranges from disk and a hide cuts off the next request", async () => {
  const { store, done } = fixture();
  try {
    const id = randomUUID();
    const { etag } = await store.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
    const object = fileObject({ store, kind: "rendition", id, contentType: "video/mp4", length: 1000, etag, validator: '"v1"' });
    const limiter = createTransferLimiter({ maxActive: 2, maxBytes: 20_000_000, chargeCap: 16_000_000 });
    const ask = (range?: string) => deliverObject(new Request("https://example.test/m", { headers: range ? { Range: range } : {} }), object, { limiter });
    const part = await ask("bytes=100-199");
    assert.equal(part.status, 206);
    assert.deepEqual(await text(part), DATA.subarray(100, 200));
    assert.equal((await ask("bytes=2000-")).status, 416);
    assert.equal((await ask()).status, 200);
    await store.quarantine("rendition", id);
    assert.equal((await ask("bytes=0-9")).status, 404);
    assert.equal((await ask()).status, 404);
  } finally { done(); }
});

test("deleting and hiding through the flows act on real files", async () => {
  const { store, done } = fixture();
  try {
    const media = randomUUID();
    const original = randomUUID();
    const rendition = randomUUID();
    await store.put("original", original, bodyOf(DATA), { maxBytes: 5000 });
    await store.put("rendition", rendition, bodyOf(DATA), { maxBytes: 5000 });
    const files = [{ kind: "original", object_id: original }, { kind: "rendition", object_id: rendition }];
    const rows = new Set([original, rendition]);
    const rpc = async (fn: string, args: Record<string, unknown>) => {
      if (fn === "hide_media") return { data: "hidden", error: null };
      if (fn === "hidden_media_files" || fn === "media_files_for_deletion") return { data: files, error: null };
      if (fn === "finish_hidden_media_relocation") return { data: "revoked", error: null };
      if (fn === "begin_media_deletion") return { data: "ok", error: null };
      if (fn === "confirm_media_file_removed") { rows.delete(args.p_object_id as string); return { data: "removed", error: null }; }
      if (fn === "finish_media_deletion") return rows.size === 0 ? { data: "deleted", error: null } : { data: null, error: { code: "55000" } };
      throw new Error(fn);
    };
    assert.deepEqual(await hideMediaFlow({ rpc, store }, media, "Synthetic"), { ok: true, result: "hidden" });
    assert.equal(await store.stat("original", original), null);
    assert.equal(await store.stat("rendition", rendition), null);
    assert.deepEqual(await deleteMediaFlow({ rpc, store }, media), { ok: true, result: "deleted" });
    assert.equal(await store.remove("original", original), "absent");
  } finally { done(); }
});

test("the media root must be private, owned by the service account and absolute", async () => {
  const { root, done } = fixture();
  try {
    await assertPrivateRoot(root);
    assert.throws(() => createObjectStore("relative/path"), TypeError);
    const open = mkdtempSync(join(tmpdir(), "bh-open-"));
    try {
      const { chmodSync } = await import("node:fs");
      chmodSync(open, 0o755);
      await assert.rejects(assertPrivateRoot(open), /0700/);
    } finally { rmSync(open, { recursive: true, force: true }); }
    const typed: ObjectStore = createObjectStore(root);
    assert.equal(typeof typed.sweep, "function");
  } finally { done(); }
});
