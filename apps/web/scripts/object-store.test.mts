import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileObject } from "../src/lib/media/storage-object.ts";
import { deliverObject } from "../src/lib/media/stream-delivery.ts";
import { createTransferLimiter } from "../src/lib/media/transfer-limiter.ts";
import { deleteMediaFlow } from "../src/lib/media/delete.ts";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import { definitelyNotCommitted, putAndRegister } from "../src/lib/db/objects.ts";
import type { Db, DbError } from "../src/lib/db/types.ts";
import {
  assertPrivateRoot, createObjectStore, liveObjectPath, ObjectExists, ObjectSizeMismatch, ObjectTooLarge, type ObjectStore,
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

// HERO-18: the registry insert commits, then its answer is lost. A synthetic database stands in for
// PostgreSQL: it records the row (the commit went through) and then reports the error a dropped
// connection gives. The stored bytes must stay for the row that now points at them; only a
// definite refusal removes them, and the sweep later settles anything left unregistered.
function registry(answer: (id: string) => { commit: boolean; error: DbError | null }) {
  const rows = new Set<string>();
  const db: Db = {
    rpc: () => { throw new Error("not used"); },
    query: async (_text, params) => {
      const id = String(params?.[0]);
      const { commit, error } = answer(id);
      if (commit) rows.add(id);
      return error ? { data: null, error } : { data: [], error: null };
    },
  };
  return { db, rows };
}
const upload = (store: ObjectStore, db: Db) => putAndRegister({
  store, db, kind: "original", path: "owner/clip.mp4", owner: randomUUID(), contentType: "video/mp4",
  body: bodyOf(DATA), maxBytes: 5000, expectedSize: DATA.length,
});

test("HERO-18: a lost answer after the registry commit keeps the stored file for its row", async () => {
  const { root, store, done } = fixture();
  try {
    for (const error of [
      { message: "Connection terminated unexpectedly" },
      { code: "ECONNRESET", message: "read ECONNRESET" },
      { code: "EPIPE", message: "write EPIPE" },
      { code: "ABORT", message: "aborted" },
      { code: "08006", message: "connection failure" },
      { code: "57P01", message: "terminating connection due to administrator command" },
      { code: "57014", message: "canceling statement due to user request" },
      { code: "XX000", message: "internal error" },
      { code: "40003", message: "statement completion unknown" },
    ]) {
      const { db, rows } = registry(() => ({ commit: true, error }));
      const stored = await upload(store, db);
      assert.equal(stored.ok, false, error.message);
      assert.equal(!stored.ok && stored.reason, "failed", `${error.message}: answered as a temporary failure (502), not a refusal`);
      const [id] = [...rows];
      assert.ok(id, `${error.message}: the row committed`);
      assert.deepEqual(await store.stat("original", id), { size: DATA.length }, `${error.message}: the bytes are still stored`);
      // Reconciliation: once past the grace period, the sweep keeps a file whose row exists.
      const old = new Date(Date.now() - 7_200_000);
      utimesSync(join(root, "originals", id.slice(0, 2), id), old, old);
      assert.equal(await store.sweep(async (kind, name) => kind === "original" && rows.has(name), 3_600_000), 0, error.message);
      assert.deepEqual(await store.stat("original", id), { size: DATA.length }, `${error.message}: kept by the sweep`);
      await store.remove("original", id);
    }
  } finally { done(); }
});

test("HERO-18: a lost answer when nothing committed leaves a file only the sweep removes", async () => {
  const { root, store, done } = fixture();
  try {
    const { db, rows } = registry(() => ({ commit: false, error: { message: "Connection terminated unexpectedly" } }));
    const stored = await upload(store, db);
    assert.equal(!stored.ok && stored.reason, "failed");
    assert.equal(rows.size, 0);
    const files = everyFile(join(root, "originals"));
    assert.equal(files.length, 1, "kept until reconciled");
    const old = new Date(Date.now() - 7_200_000);
    utimesSync(files[0], old, old);
    assert.equal(await store.sweep(async (kind, name) => kind === "original" && rows.has(name), 3_600_000), 1);
    assert.deepEqual(everyFile(join(root, "originals")), [], "no row accepted it, so the sweep removed it");
  } finally { done(); }
});

test("HERO-18: a definite refusal still removes the stored file at once", async () => {
  const { root, store, done } = fixture();
  try {
    for (const [code, reason] of [["23505", "exists"], ["53400", "quota"], ["42501", "refused"], ["P0001", "refused"], ["40001", "refused"]] as const) {
      const { db, rows } = registry(() => ({ commit: false, error: { code, message: "refused by the database" } }));
      const stored = await upload(store, db);
      assert.equal(!stored.ok && stored.reason, reason, code);
      assert.equal(rows.size, 0);
      assert.deepEqual(everyFile(join(root, "originals")), [], `${code}: no bytes left behind`);
    }
    // A success registers and keeps the file.
    const { db, rows } = registry(() => ({ commit: true, error: null }));
    const stored = await upload(store, db);
    assert.ok(stored.ok && rows.has(stored.id));
    assert.deepEqual(await store.stat("original", stored.ok ? stored.id : ""), { size: DATA.length });
  } finally { done(); }
});

test("HERO-18: only a PostgreSQL answer counts as a definite rollback", () => {
  for (const code of ["23505", "53400", "42501", "P0001", "40001", "F0000", "HV000", "22P02"]) {
    assert.equal(definitelyNotCommitted({ code, message: "" }), true, code);
  }
  for (const code of [undefined, "", "ABORT", "EPIPE", "EPERM", "ECONNRESET", "ETIMEDOUT", "08000", "08006", "08P01", "57P01", "57014", "58030", "XX000", "40003", "PGRST116"]) {
    assert.equal(definitelyNotCommitted({ code, message: "" }), false, String(code));
  }
});

test("HERO-33: unquarantine puts the very same bytes back live, repeats safely and never overwrites", async () => {
  const { root, store, done } = fixture();
  try {
    const id = randomUUID();
    const { etag } = await store.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
    const livePath = join(root, "renditions", id.slice(0, 2), id);
    assert.equal(liveObjectPath(root, "rendition", id), livePath);
    const inode = statSync(livePath).ino;
    await store.quarantine("rendition", id);
    assert.equal(await store.stat("rendition", id), null);
    assert.equal(await store.unquarantine("rendition", id), "moved");
    assert.equal(statSync(livePath).ino, inode, "the same file, not a copy");
    assert.equal(statSync(livePath).mode & 0o777, 0o600);
    assert.ok(!existsSync(join(root, "quarantine", "rendition", id)));
    assert.deepEqual(await store.readAll("rendition", id, { size: DATA.length, etag }, new AbortController().signal), DATA);
    assert.equal(await store.unquarantine("rendition", id), "moved", "a repeat is still a success");
    assert.equal(await store.unquarantine("rendition", randomUUID()), "absent");
    // hide, unhide, hide, unhide.
    assert.equal(await store.quarantine("rendition", id), "moved");
    assert.equal(await store.unquarantine("rendition", id), "moved");
    assert.equal(statSync(livePath).ino, inode);

    // HERO-37: two names for one file (an older version's unhide stopped between link and unlink). The
    // file is live, so an unhide succeeds, but it removes no name (that removal could race a hide and drop
    // the last one); a hide refuses, because the file would still be live. Both names stay for a person.
    await store.quarantine("rendition", id);
    linkSync(join(root, "quarantine", "rendition", id), livePath);
    assert.equal(await store.unquarantine("rendition", id), "moved");
    assert.ok(existsSync(livePath) && existsSync(join(root, "quarantine", "rendition", id)), "unhide keeps both names");
    await assert.rejects(store.quarantine("rendition", id), /still has a live name/);
    assert.equal(statSync(livePath).ino, inode, "hide keeps the live name");
    assert.equal(statSync(join(root, "quarantine", "rendition", id)).ino, inode, "and the quarantined one");
    rmSync(join(root, "quarantine", "rendition", id));

    // A different live file under the same id is never replaced, and the quarantined copy is kept.
    await store.quarantine("rendition", id);
    writeFileSync(livePath, "other", { mode: 0o600 });
    await assert.rejects(store.unquarantine("rendition", id));
    assert.equal(readFileSync(livePath, "utf8"), "other");
    assert.ok(existsSync(join(root, "quarantine", "rendition", id)));
    rmSync(livePath);

    // Never a symlink, from either side.
    const secret = join(root, "secret.txt");
    writeFileSync(secret, "secret", { mode: 0o600 });
    const sneaky = randomUUID();
    symlinkSync(secret, join(root, "quarantine", "rendition", sneaky));
    await assert.rejects(store.unquarantine("rendition", sneaky));
    assert.equal(await store.stat("rendition", sneaky), null);
    symlinkSync(secret, livePath);
    await assert.rejects(store.unquarantine("rendition", id));
    assert.equal(readFileSync(secret, "utf8"), "secret");

    // Invalid ids and kinds never reach the disk.
    for (const bad of ["../x", "", "not-a-uuid", `${id}/..`]) await assert.rejects(store.unquarantine("rendition", bad));
    await assert.rejects(store.unquarantine("other" as "rendition", id));
    assert.throws(() => liveObjectPath(root, "rendition", "../x"));
    assert.throws(() => liveObjectPath("relative", "rendition", id));
  } finally { done(); }
});

test("HERO-33: unquarantine creates a missing live folder privately", async () => {
  const { root, store, done } = fixture();
  try {
    const id = randomUUID();
    await store.put("original", id, bodyOf(DATA), { maxBytes: 5000 });
    await store.quarantine("original", id);
    rmSync(join(root, "originals", id.slice(0, 2)), { recursive: true });
    assert.equal(await store.unquarantine("original", id), "moved");
    assert.equal(statSync(join(root, "originals", id.slice(0, 2))).mode & 0o077, 0);
    assert.deepEqual(await store.stat("original", id), { size: DATA.length });
  } finally { done(); }
});

test("Phase 2 (Reviewer M1): a delete racing an unhide never leaves a copy, at every interleaving", async () => {
  // Each case pauses one operation at a named step and runs the other to completion right there.
  for (const pause of ["remove:live", "remove:quarantine", "unquarantine:checked", "unquarantine:moved"] as const) {
    const { root, done } = fixture();
    try {
      const id = randomUUID();
      const plain = createObjectStore(root);
      await plain.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
      await plain.quarantine("rendition", id);
      let other: Promise<unknown> | null = null;
      let fired = false;
      const paused = createObjectStore(root, {
        async onStep(step) {
          if (step !== pause || fired) return;
          fired = true;
          // Interleave: the other operation runs entirely inside this pause.
          other = pause.startsWith("remove") ? plain.unquarantine("rendition", id).catch((error: unknown) => error) : plain.remove("rendition", id);
          await other;
        },
      });
      const first = pause.startsWith("remove") ? paused.remove("rendition", id) : paused.unquarantine("rendition", id).catch((error: unknown) => error);
      await first;
      assert.ok(fired, pause);
      await other;
      assert.deepEqual(everyFile(root).filter((path) => path.includes(id)), [], `${pause}: nothing left behind`);
      assert.equal(await plain.stat("rendition", id, { quarantined: true }), null, pause);
    } finally { done(); }
  }
});

test("Phase 2 (Reviewer M1): a link that appears behind the first unlink is found by the next pass", async () => {
  // Pause after the live unlink and link the quarantined copy back live, as an unhide does: a second
  // pass must find and remove the live copy.
  const { root, done } = fixture();
  try {
    const id = randomUUID();
    const plain = createObjectStore(root);
    await plain.put("original", id, bodyOf(DATA), { maxBytes: 5000 });
    await plain.quarantine("original", id);
    const steps: string[] = [];
    const store = createObjectStore(root, {
      onStep(step) {
        steps.push(step);
        if (steps.length === 1) linkSync(join(root, "quarantine", "original", id), join(root, "originals", id.slice(0, 2), id));
      },
    });
    assert.equal(await store.remove("original", id), "removed");
    assert.equal(await plain.stat("original", id, { quarantined: true }), null);
    assert.deepEqual(steps, [
      "remove:live", "remove:quarantine", // finds the quarantined name; the live link appeared behind it
      "remove:quarantine", "remove:live", // the reverse order finds the live copy
      "remove:live", "remove:quarantine", "remove:quarantine", "remove:live", // two empty passes, one each way
    ]);
  } finally { done(); }
});

test("Phase 2 (Reviewer M1): sweep also removes stale, unknown quarantined files and keeps known ones", async () => {
  const { root, store, done } = fixture();
  try {
    const known = randomUUID();
    const orphan = randomUUID();
    const fresh = randomUUID();
    for (const id of [known, orphan, fresh]) {
      await store.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
      await store.quarantine("rendition", id);
    }
    const old = new Date(Date.now() - 3_600_000 * 2);
    for (const id of [known, orphan]) utimesSync(join(root, "quarantine", "rendition", id), old, old);
    writeFileSync(join(root, "quarantine", "rendition", "notes.txt"), "keep");
    utimesSync(join(root, "quarantine", "rendition", "notes.txt"), old, old);
    const knows = async (kind: string, id: string) => kind === "rendition" && id === known;
    assert.equal(await store.sweep(knows, 3_600_000, { dryRun: true }), 1);
    assert.ok(existsSync(join(root, "quarantine", "rendition", orphan)), "a dry run removes nothing");
    assert.equal(await store.sweep(knows, 3_600_000), 1);
    assert.ok(!existsSync(join(root, "quarantine", "rendition", orphan)));
    for (const id of [known, fresh]) assert.ok(existsSync(join(root, "quarantine", "rendition", id)));
    assert.ok(existsSync(join(root, "quarantine", "rendition", "notes.txt")), "a foreign name is left for a person");
  } finally { done(); }
});

test("Phase 2 (Security B, C): moves refuse symlinked folders; inherited keys are not kinds", async () => {
  const { root, store, done } = fixture();
  try {
    const elsewhere = mkdtempSync(join(tmpdir(), "bh-elsewhere-"));
    try {
      // quarantine/<kind> replaced by a link to another folder: neither move follows it.
      const id = randomUUID();
      await store.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
      mkdirSync(join(root, "quarantine"), { recursive: true, mode: 0o700 });
      symlinkSync(elsewhere, join(root, "quarantine", "rendition"));
      await assert.rejects(store.quarantine("rendition", id), /not a real directory/);
      assert.deepEqual(await store.stat("rendition", id), { size: DATA.length }, "the live file did not move");
      writeFileSync(join(elsewhere, id), "planted", { mode: 0o600 });
      rmSync(join(root, "renditions", id.slice(0, 2), id));
      await assert.rejects(store.unquarantine("rendition", id), /not a real directory/);
      assert.equal(await store.stat("rendition", id), null, "nothing from outside went live");
      rmSync(join(root, "quarantine", "rendition"));

      // A live <aa> folder replaced by a link.
      const other = randomUUID();
      await store.put("original", other, bodyOf(DATA), { maxBytes: 5000 });
      await store.quarantine("original", other);
      rmSync(join(root, "originals", other.slice(0, 2)), { recursive: true });
      symlinkSync(elsewhere, join(root, "originals", other.slice(0, 2)));
      await assert.rejects(store.unquarantine("original", other), /not a real directory/);
      assert.ok(!existsSync(join(elsewhere, other)), "nothing was linked through the symlink");
      assert.ok(existsSync(join(root, "quarantine", "original", other)));
    } finally { rmSync(elsewhere, { recursive: true, force: true }); }

    for (const kind of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      await assert.rejects(store.remove(kind as "original", randomUUID()), TypeError, kind);
      await assert.rejects(store.unquarantine(kind as "original", randomUUID()), TypeError, kind);
      assert.throws(() => liveObjectPath(root, kind as "original", randomUUID()), TypeError, kind);
    }
  } finally { done(); }
});

test("HERO-37: two unhides and a hide never lose the file, wherever the first unhide pauses", async (t) => {
  // Unhide A stops at its n-th step (a promise barrier, no timers); unhide B and then a hide run to the
  // end inside that pause; then A goes on. Steps are matched by their "unquarantine:" prefix, so the
  // same test runs against any version of the store, and every step A reports is tried.
  const pauses = async () => {
    const { root, done } = fixture();
    try {
      const id = randomUUID();
      const plain = createObjectStore(root);
      await plain.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
      await plain.quarantine("rendition", id);
      const steps: string[] = [];
      await createObjectStore(root, { onStep(step) { if (step.startsWith("unquarantine:")) steps.push(step); } }).unquarantine("rendition", id);
      return steps;
    } finally { done(); }
  };
  const every = await pauses();
  assert.ok(every.length > 0, "unquarantine reports at least one step");
  t.diagnostic(`unhide A pauses at: ${every.join(", ")}`);
  for (let n = 0; n < every.length; n += 1) {
    const { root, done } = fixture();
    try {
      const id = randomUUID();
      const livePath = join(root, "renditions", id.slice(0, 2), id);
      const quarantinePath = join(root, "quarantine", "rendition", id);
      const plain = createObjectStore(root);
      await plain.put("rendition", id, bodyOf(DATA), { maxBytes: 5000 });
      await plain.quarantine("rendition", id);
      let seen = 0;
      let at = "";
      let reached!: () => void;
      let release!: () => void;
      const paused = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const a = createObjectStore(root, {
        async onStep(step) {
          if (!step.startsWith("unquarantine:") || seen++ !== n) return;
          at = step;
          reached();
          await gate;
        },
      });
      const first = a.unquarantine("rendition", id).catch((error: unknown) => error);
      await paused;
      const second = await plain.unquarantine("rendition", id).catch((error: unknown) => error);
      const hide = await plain.quarantine("rendition", id).catch((error: unknown) => error);
      release();
      const result = await first;
      const names = [livePath, quarantinePath].filter((path) => existsSync(path));
      assert.equal(names.length, 1,
        `paused at ${at}: ${names.length} names left (unhide A ${String(result)}, unhide B ${String(second)}, hide ${String(hide)})`);
      assert.deepEqual(readFileSync(names[0]), DATA, `${at}: the original bytes`);
      // The store still works both ways on what is left.
      assert.equal(await plain.quarantine("rendition", id), "moved", at);
      assert.equal(await plain.unquarantine("rendition", id), "moved", at);
      assert.deepEqual(readFileSync(livePath), DATA, at);
      assert.ok(!existsSync(quarantinePath), at);
    } finally { done(); }
  }
});
