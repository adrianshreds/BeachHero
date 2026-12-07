import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileObject, strongEtag } from "../src/lib/media/storage-object.ts";
import { createObjectStore } from "../src/lib/storage/object-store.ts";
import { deliverObject, readObjectBytes, transferDeadlineMs, type DeliveryObject, type Scheduler } from "../src/lib/media/stream-delivery.ts";
import { renditionValidator } from "../src/lib/media/validator.ts";
import { createTransferLimiter, type TransferLimiter } from "../src/lib/media/transfer-limiter.ts";

const MB = 1_000_000;
const limiter = () => createTransferLimiter({ maxActive: 2, maxBytes: 20 * MB, chargeCap: 16 * MB });
const req = (range?: string, init: RequestInit = {}) =>
  new Request("https://example.test/api/media/x", { ...init, headers: range ? { Range: range } : {} });

// A synthetic upstream that fabricates bytes on demand and counts what it was
// asked for and what was actually pulled, so no test allocates the whole object.
function fakeStorage(length: number, options: { honorRange?: boolean; failFirst?: number; etag?: string } = {}) {
  const log = { opens: 0, ranges: [] as (string | null)[], pulled: 0 };
  const object: DeliveryObject = {
    contentType: "video/mp4", length, etag: options.etag,
    async open(range, signal) {
      log.opens += 1;
      log.ranges.push(range ? `${range.start}-${range.end}` : null);
      if (log.opens <= (options.failFirst ?? 0)) return new Response("busy", { status: 503 });
      const start = options.honorRange === false || !range ? 0 : range.start;
      const end = options.honorRange === false || !range ? length - 1 : range.end;
      let position = start;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (signal.aborted) return controller.error(signal.reason);
          if (position > end) return controller.close();
          const size = Math.min(65_536, end - position + 1);
          log.pulled += size;
          const chunk = new Uint8Array(size);
          for (let i = 0; i < size; i++) chunk[i] = (position + i) % 251;
          controller.enqueue(chunk);
          position += size;
        },
      }, { highWaterMark: 0 });
      const headers: Record<string, string> = { "content-length": String(end - start + 1) };
      if (options.etag) headers.etag = options.etag;
      if (range && options.honorRange !== false) headers["content-range"] = `bytes ${start}-${end}/${length}`;
      return new Response(body, { status: range && options.honorRange !== false ? 206 : 200, headers });
    },
  };
  return { object, log };
}

async function drain(response: Response) {
  let total = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) total += chunk.byteLength;
  return total;
}

test("the limiter bounds slots and bytes, charges a long range at most its cap, and releases once", () => {
  const l = createTransferLimiter({ maxActive: 2, maxBytes: 20 * MB, chargeCap: 16 * MB });
  const a = l.acquire(150 * MB);
  assert.ok(a, "a lone transfer is always admitted");
  assert.deepEqual(l.stats(), { active: 1, charged: 16 * MB });
  assert.equal(l.acquire(10 * MB), null, "the byte budget refuses a transfer that would exceed it");
  const b = l.acquire(1000);
  assert.ok(b);
  assert.equal(l.acquire(1), null, "slots are bounded");
  b.release(); b.release();
  assert.deepEqual(l.stats(), { active: 1, charged: 16 * MB });
  a.release();
  assert.deepEqual(l.stats(), { active: 0, charged: 0 });
});

test("a 100 byte range of a 150 MB object fetches only that range and holds nothing afterwards", async () => {
  const l = limiter();
  const { object, log } = fakeStorage(150 * MB);
  const response = await deliverObject(req("bytes=75000000-75000099"), object, { limiter: l });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 75000000-75000099/150000000");
  assert.equal(response.headers.get("content-length"), "100");
  assert.deepEqual(log.ranges, ["75000000-75000099"]);
  assert.equal(await drain(response), 100);
  assert.ok(log.pulled <= 65_536, `pulled ${log.pulled} bytes upstream`);
  assert.deepEqual(l.stats(), { active: 0, charged: 0 });
});

test("a suffix range and an open range ask Storage for exactly those bytes", async () => {
  const tail = fakeStorage(150 * MB);
  assert.equal((await deliverObject(req("bytes=-100"), tail.object, { limiter: limiter() })).status, 206);
  assert.deepEqual(tail.log.ranges, ["149999900-149999999"]);
  const open = fakeStorage(1000);
  const r = await deliverObject(req("bytes=990-"), open.object, { limiter: limiter() });
  assert.equal(r.headers.get("content-range"), "bytes 990-999/1000");
  assert.deepEqual(open.log.ranges, ["990-999"]);
  await drain(r);
});

test("an unsatisfiable range answers 416 without contacting Storage or taking a slot", async () => {
  const l = limiter();
  const { object, log } = fakeStorage(1000);
  const response = await deliverObject(req("bytes=1000-"), object, { limiter: l });
  assert.equal(response.status, 416);
  assert.equal(response.headers.get("content-range"), "bytes */1000");
  assert.equal(log.opens, 0);
  assert.deepEqual(l.stats(), { active: 0, charged: 0 });
});

test("a full request streams 200 with validated headers, never public caching", async () => {
  const { object, log } = fakeStorage(200_000);
  const response = await deliverObject(req(), object, { limiter: limiter(), headers: { "Content-Disposition": 'attachment; filename="x.mp4"' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-length"), "200000");
  assert.equal(response.headers.get("accept-ranges"), "bytes");
  assert.match(response.headers.get("cache-control") ?? "", /private, no-store/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename="x.mp4"');
  assert.deepEqual(log.ranges, [null]);
  assert.equal(await drain(response), 200_000);
});

test("backpressure: an unread response does not pull the whole object", async () => {
  const l = limiter();
  const { object, log } = fakeStorage(150 * MB);
  const response = await deliverObject(req(), object, { limiter: l });
  const reader = response.body!.getReader();
  await reader.read();
  assert.ok(log.pulled <= 3 * 65_536, `pulled ${log.pulled}`);
  await reader.cancel();
  assert.deepEqual(l.stats(), { active: 0, charged: 0 });
});

test("slots are held until the stream ends, and refused transfers answer 503 with Retry-After", async () => {
  const l = limiter();
  const a = await deliverObject(req("bytes=0-99"), fakeStorage(1000).object, { limiter: l });
  const b = await deliverObject(req("bytes=0-99"), fakeStorage(1000).object, { limiter: l });
  assert.deepEqual([a.status, b.status], [206, 206]);
  assert.equal(l.stats().active, 2, "held while the bodies are unread");
  const refused = await deliverObject(req("bytes=0-99"), fakeStorage(1000).object, { limiter: l });
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get("retry-after"), "1");
  await drain(a);
  assert.equal(l.stats().active, 1);
  assert.equal((await deliverObject(req("bytes=0-99"), fakeStorage(1000).object, { limiter: l })).status, 206);
  await b.body!.cancel();
});

test("a client disconnect before the body is read releases the slot and aborts Storage", async () => {
  const l = limiter();
  const controller = new AbortController();
  let upstreamSignal: AbortSignal | undefined;
  const { object } = fakeStorage(1_000_000);
  const open = object.open;
  object.open = (range, signal) => { upstreamSignal = signal; return open(range, signal); };
  const response = await deliverObject(new Request("https://example.test/x", { signal: controller.signal }), object, { limiter: l });
  assert.equal(l.stats().active, 1);
  controller.abort();
  assert.equal(l.stats().active, 0);
  assert.equal(upstreamSignal?.aborted, true);
  await response.body!.cancel().catch(() => undefined);
  assert.equal(l.stats().active, 0);
});

test("a stream error from Storage releases the slot", async () => {
  const l = limiter();
  const object: DeliveryObject = {
    contentType: "video/mp4", length: 1000,
    open: async () => new Response(new ReadableStream({
      pull(controller) { controller.error(new Error("reset")); },
    }), { status: 200, headers: { "content-length": "1000" } }),
  };
  const response = await deliverObject(req(), object, { limiter: l });
  await assert.rejects(drain(response));
  assert.equal(l.stats().active, 0);
});

test("Storage ending early or sending too much fails the stream and releases the slot", async () => {
  for (const sent of [500, 1500]) {
    const l = limiter();
    const object: DeliveryObject = {
      contentType: "video/mp4", length: 1000,
      open: async () => new Response(new Uint8Array(sent), { status: 200, headers: { "content-length": "1000" } }),
    };
    const response = await deliverObject(req(), object, { limiter: l });
    await assert.rejects(drain(response));
    assert.equal(l.stats().active, 0);
  }
});

test("an upstream that ignores Range is refused rather than buffered or overfetched", async () => {
  const l = limiter();
  const { object, log } = fakeStorage(150 * MB, { honorRange: false });
  const response = await deliverObject(req("bytes=0-99"), object, { limiter: l });
  assert.equal(response.status, 502);
  assert.ok(log.pulled <= 65_536);
  assert.deepEqual(l.stats(), { active: 0, charged: 0 });
});

test("a replaced revision (different validator) is refused", async () => {
  const { object } = fakeStorage(1000, { etag: '"other"' });
  object.etag = '"expected"';
  assert.equal((await deliverObject(req("bytes=0-9"), object, { limiter: limiter() })).status, 502);
});

test("a missing object is 404 and one transient upstream failure is retried once", async () => {
  const gone: DeliveryObject = { contentType: "video/mp4", length: 10, open: async () => new Response("{}", { status: 404 }) };
  assert.equal((await deliverObject(req(), gone, { limiter: limiter() })).status, 404);
  const flaky = fakeStorage(1000, { failFirst: 1 });
  const ok = await deliverObject(req("bytes=0-9"), flaky.object, { limiter: limiter(), retryDelayMs: 1 });
  assert.equal(ok.status, 206);
  assert.equal(flaky.log.opens, 2);
  await drain(ok);
  const dead = fakeStorage(1000, { failFirst: 5 });
  const l = limiter();
  assert.equal((await deliverObject(req(), dead.object, { limiter: l, retryDelayMs: 1 })).status, 502);
  assert.equal(dead.log.opens, 2, "only one retry");
  assert.deepEqual(l.stats(), { active: 0, charged: 0 });
});

test("HEAD answers headers without a slot or a Storage read", async () => {
  const l = limiter();
  const { object, log } = fakeStorage(1000);
  const response = await deliverObject(new Request("https://example.test/x", { method: "HEAD" }), object, { limiter: l });
  assert.equal(response.status, 200);
  assert.equal(log.opens, 0);
  assert.equal(l.stats().active, 0);
});

test("readObjectBytes holds a slot, refuses oversize objects before fetching, and returns exact bytes", async () => {
  const l = limiter();
  const big = fakeStorage(60 * MB);
  assert.deepEqual(await readObjectBytes(big.object, { limiter: l, maxBytes: 50 * MB, signal: new AbortController().signal }), { ok: false, status: 413 });
  assert.equal(big.log.opens, 0);
  const small = fakeStorage(300_000);
  const result = await readObjectBytes(small.object, { limiter: l, maxBytes: 50 * MB, signal: new AbortController().signal });
  assert.ok(result.ok && result.bytes.length === 300_000);
  assert.deepEqual(l.stats(), { active: 0, charged: 0 });
  const full = createTransferLimiter({ maxActive: 1, maxBytes: 20 * MB, chargeCap: 16 * MB });
  full.acquire(1);
  assert.deepEqual(await readObjectBytes(small.object, { limiter: full, maxBytes: 50 * MB, signal: new AbortController().signal }), { ok: false, status: 503 });
});

test("the file adapter reads only the requested range of the stored file, with no URL", async () => {
  const root = mkdtempSync(join(tmpdir(), "bh-delivery-"));
  try {
    const store = createObjectStore(root);
    const id = "61300000-0000-4000-8003-0000000000aa";
    const bytes = Buffer.from("0123456789");
    const stored = await store.put("rendition", id, new Response(bytes).body!, { maxBytes: 100, expectedSize: 10 });
    const object = fileObject({ store, kind: "rendition", id, contentType: "video/mp4", length: 10, etag: stored.etag });
    const part = await object.open({ start: 2, end: 5 }, new AbortController().signal);
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 2-5/10");
    assert.equal(part.headers.get("content-length"), "4");
    assert.equal(Buffer.from(await part.arrayBuffer()).toString(), "2345");
    // The same object delivers through the shared transfer path, validator and all.
    const delivered = await deliverObject(req("bytes=0-3"), object, { limiter: limiter() });
    assert.equal(delivered.status, 206);
    assert.equal(Buffer.from(await delivered.arrayBuffer()).toString(), "0123");
    // A length that disagrees with the file fails closed.
    const wrong = fileObject({ store, kind: "rendition", id, contentType: "video/mp4", length: 11 });
    assert.equal((await wrong.open(null, new AbortController().signal)).status, 404);
    assert.equal(strongEtag("W/\"x\""), null);
    assert.equal(strongEtag("abc"), '"abc"');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


// ---- Lifecycle: opening timeout, transfer deadline, idle clients and races ----------------

// Time is whatever the test says: timers fire only when fire() is called.
function manualClock() {
  const timers: { fire: () => void; ms: number; live: boolean }[] = [];
  const schedule: Scheduler = (fire, ms) => {
    const timer = { fire, ms, live: true };
    timers.push(timer);
    return () => { timer.live = false; };
  };
  return {
    schedule,
    live: (ms: number) => timers.filter((timer) => timer.live && timer.ms === ms),
    fire(ms: number) {
      for (const timer of timers.filter((candidate) => candidate.live && candidate.ms === ms)) {
        timer.live = false;
        timer.fire();
      }
    },
  };
}

// Counts every call to release, not only the first, to prove a slot is freed exactly once.
function countingLimiter(max = 2) {
  let active = 0;
  const counts = { releases: 0 };
  const limiter: TransferLimiter = {
    acquire() {
      if (active >= max) return null;
      active += 1;
      let freed = false;
      return { release() { counts.releases += 1; if (!freed) { freed = true; active -= 1; } } };
    },
    stats: () => ({ active, charged: 0 }),
  };
  return { limiter, counts };
}

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 500 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.ok(condition(), "condition was not reached");
};

// Storage answers at once, sends one chunk, then stalls until it is cancelled or aborted.
function stallingStorage(length = 1_000_000) {
  const seen = { cancelled: false, signal: undefined as AbortSignal | undefined, opens: 0 };
  const object: DeliveryObject = {
    contentType: "video/mp4", length,
    async open(range, signal) {
      seen.opens += 1;
      seen.signal = signal;
      let sentFirst = false;
      const count = range ? range.end - range.start + 1 : length;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sentFirst) { sentFirst = true; return controller.enqueue(new Uint8Array(10)); }
          return new Promise<void>((_, reject) => signal.addEventListener("abort", () => { reject(signal.reason); }, { once: true }));
        },
        cancel() { seen.cancelled = true; },
      }, { highWaterMark: 0 });
      return new Response(body, { status: range ? 206 : 200, headers: {
        "content-length": String(count), ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${length}` } : {}),
      } });
    },
  };
  return { object, seen };
}

test("the opening timer ends when headers arrive, while cancellation and the transfer deadline stay", async () => {
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  const { object, log } = fakeStorage(200_000);
  let upstreamSignal: AbortSignal | undefined;
  const open = object.open;
  object.open = (range, signal) => { upstreamSignal = signal; return open(range, signal); };
  const response = await deliverObject(req(), object, { limiter, schedule: clock.schedule, openTimeoutMs: 15_000, maxTransferMs: 300_000 });
  assert.equal(response.status, 200);
  assert.equal(clock.live(15_000).length, 0, "the opening timer is cancelled once headers arrive");
  assert.equal(clock.live(300_000).length, 1, "the transfer deadline is still pending");
  clock.fire(15_000);
  assert.equal(upstreamSignal?.aborted, false, "the opening timeout cannot abort an open body");
  assert.equal(await drain(response), 200_000);
  assert.ok(log.pulled >= 200_000);
  assert.equal(clock.live(300_000).length, 0, "completion cancels the deadline");
  assert.deepEqual([counts.releases, limiter.stats().active], [1, 0]);
});

test("an upstream that sends no headers fails after the opening time, is tried once more, then answers 502", async () => {
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  let opens = 0;
  const object: DeliveryObject = {
    contentType: "video/mp4", length: 1000,
    open: (_range, signal) => { opens += 1; return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })); },
  };
  const pending = deliverObject(req(), object, { limiter, schedule: clock.schedule, retryDelayMs: 1, openTimeoutMs: 15_000 });
  await until(() => clock.live(15_000).length === 1);
  clock.fire(15_000);
  await until(() => opens === 2 && clock.live(15_000).length === 1);
  clock.fire(15_000);
  assert.equal((await pending).status, 502);
  assert.equal(opens, 2);
  assert.deepEqual([counts.releases, limiter.stats().active, clock.live(300_000).length], [1, 0, 0]);
});

test("the transfer deadline cancels a stalled Storage body, errors the response and frees the slot once", async () => {
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  const { object, seen } = stallingStorage();
  const response = await deliverObject(req(), object, { limiter, schedule: clock.schedule, maxTransferMs: 300_000 });
  const reader = response.body!.getReader();
  assert.equal((await reader.read()).value?.length, 10);
  const stalled = reader.read();
  const outcome = assert.rejects(stalled, /took too long/);
  clock.fire(300_000);
  await outcome;
  assert.equal(seen.signal?.aborted, true);
  assert.equal(seen.cancelled, true, "the upstream reader is cancelled");
  assert.deepEqual([counts.releases, limiter.stats().active], [1, 0]);
});

test("an idle client cannot keep a slot: the deadline ends an unread response by itself", async () => {
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  const { object, seen } = stallingStorage();
  const response = await deliverObject(req(), object, { limiter, schedule: clock.schedule, maxTransferMs: 300_000 });
  assert.equal(limiter.stats().active, 1, "held while the client has not read");
  clock.fire(300_000); // nothing ever pulls the stream
  assert.deepEqual([counts.releases, limiter.stats().active], [1, 0]);
  assert.equal(seen.signal?.aborted, true);
  await until(() => seen.cancelled);
  await assert.rejects(response.body!.getReader().read(), /took too long/);
  assert.equal(counts.releases, 1);
});

test("a client that reads one chunk and then goes idle is also ended at the deadline", async () => {
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  const { object, seen } = stallingStorage();
  const response = await deliverObject(req(), object, { limiter, schedule: clock.schedule, maxTransferMs: 300_000 });
  const reader = response.body!.getReader();
  await reader.read();
  clock.fire(300_000); // no read is pending
  assert.deepEqual([counts.releases, limiter.stats().active, seen.signal?.aborted], [1, 0, true]);
  await assert.rejects(reader.read(), /took too long/);
});

test("deadline, cancel, disconnect and completion race to exactly one release and leave nothing running", async () => {
  const orders: [string, (ctx: { clock: ReturnType<typeof manualClock>; response: Response; abort: () => void }) => Promise<void> | void][] = [
    ["deadline then cancel", async ({ clock, response }) => { clock.fire(300_000); await response.body!.cancel().catch(() => undefined); }],
    ["cancel then deadline", async ({ clock, response }) => { await response.body!.cancel(); clock.fire(300_000); }],
    ["disconnect then deadline", ({ clock, abort }) => { abort(); clock.fire(300_000); }],
    ["deadline then disconnect", ({ clock, abort }) => { clock.fire(300_000); abort(); }],
    ["disconnect then cancel", async ({ response, abort }) => { abort(); await response.body!.cancel().catch(() => undefined); }],
    ["cancel then disconnect", async ({ response, abort }) => { await response.body!.cancel(); abort(); }],
  ];
  for (const [name, run] of orders) {
    const clock = manualClock();
    const { limiter, counts } = countingLimiter();
    const { object, seen } = stallingStorage();
    const controller = new AbortController();
    const response = await deliverObject(new Request("https://example.test/x", { signal: controller.signal }), object, { limiter, schedule: clock.schedule, maxTransferMs: 300_000 });
    await run({ clock, response, abort: () => controller.abort() });
    await until(() => seen.cancelled || seen.signal?.aborted === true);
    assert.deepEqual([counts.releases, limiter.stats().active, clock.live(300_000).length], [1, 0, 0], name);
    assert.equal(seen.signal?.aborted, true, name);
  }
  // Completion first: the later deadline has nothing left to do.
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  const { object, log } = fakeStorage(70_000);
  const response = await deliverObject(req(), object, { limiter, schedule: clock.schedule, maxTransferMs: 300_000 });
  assert.equal(await drain(response), 70_000);
  clock.fire(300_000);
  assert.deepEqual([counts.releases, limiter.stats().active, clock.live(300_000).length], [1, 0, 0]);
  assert.ok(log.pulled >= 70_000);
});

test("a deadline that passes while Storage is still answering ends the transfer without a response body", async () => {
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  let release!: (response: Response) => void;
  const body = new ReadableStream<Uint8Array>({ pull() { /* never */ } });
  let bodyCancelled = false;
  const late = new Response(new ReadableStream({ cancel() { bodyCancelled = true; } }), { status: 200, headers: { "content-length": "1000" } });
  void body;
  const object: DeliveryObject = { contentType: "video/mp4", length: 1000, open: () => new Promise<Response>((resolve) => { release = resolve; }) };
  const pending = deliverObject(req(), object, { limiter, schedule: clock.schedule, maxTransferMs: 300_000 });
  await until(() => clock.live(300_000).length === 1 && release !== undefined);
  clock.fire(300_000);
  release(late);
  const response = await pending;
  assert.equal(response.status, 504);
  assert.equal(bodyCancelled, true, "the late body is cancelled");
  assert.deepEqual([counts.releases, limiter.stats().active], [1, 0]);
});

test("readObjectBytes ends its opening timer at headers and stops a stalled body at the deadline", async () => {
  const clock = manualClock();
  const { limiter, counts } = countingLimiter();
  const { object, seen } = stallingStorage(100);
  const signal = new AbortController().signal;
  const pending = readObjectBytes(object, { limiter, maxBytes: 1000, signal, schedule: clock.schedule, maxTransferMs: 60_000 });
  await until(() => seen.opens === 1 && clock.live(15_000).length === 0);
  assert.equal(clock.live(60_000).length, 1);
  clock.fire(60_000);
  assert.deepEqual(await pending, { ok: false, status: 504 });
  assert.equal(seen.signal?.aborted, true);
  assert.deepEqual([counts.releases, limiter.stats().active], [1, 0]);
  const done = countingLimiter();
  const fine = await readObjectBytes(fakeStorage(1000).object, { limiter: done.limiter, maxBytes: 1000, signal, schedule: manualClock().schedule });
  assert.ok(fine.ok);
  assert.deepEqual([done.counts.releases, done.limiter.stats().active], [1, 0]);
});

// ---- Resume: opaque validator, If-Range, idle cutoff and size-scaled deadlines ------------------

const KEY = "61300000-0000-4000-8003-000000000001";
const REVISION = "6130-source-revision-9f3a";

test("the validator is a stable strong ETag that changes with the object and reveals nothing", () => {
  const tag = renditionValidator(KEY, REVISION, 150_000_000);
  assert.match(tag, /^"[A-Za-z0-9_-]{32}"$/);
  assert.equal(tag, renditionValidator(KEY, REVISION, 150_000_000));
  for (const other of [renditionValidator("other", REVISION, 150_000_000), renditionValidator(KEY, "next", 150_000_000),
    renditionValidator(KEY, REVISION, 149_999_999)]) assert.notEqual(other, tag);
  assert.ok(!tag.includes(REVISION) && !tag.includes(KEY) && !/61300000|source|revision/.test(tag));
});

test("If-Range resumes only against the exact strong validator", async () => {
  const validator = renditionValidator(KEY, REVISION, 1000);
  const withValidator = () => ({ ...fakeStorage(1000).object, validator });
  const get = (headers: Record<string, string>) =>
    deliverObject(new Request("https://example.test/x", { headers }), withValidator(), { limiter: limiter() });
  const cases: [string, Record<string, string>, number, string | null][] = [
    ["Range with the matching tag resumes", { Range: "bytes=100-", "If-Range": validator }, 206, "bytes 100-999/1000"],
    ["Range alone resumes", { Range: "bytes=100-" }, 206, "bytes 100-999/1000"],
    ["a stale tag restarts from byte zero", { Range: "bytes=100-", "If-Range": '"stale"' }, 200, null],
    ["a weak form of the tag restarts", { Range: "bytes=100-", "If-Range": `W/${validator}` }, 200, null],
    ["an HTTP date restarts", { Range: "bytes=100-", "If-Range": "Wed, 21 Oct 2026 07:28:00 GMT" }, 200, null],
    ["If-Range without Range is a plain 200", { "If-Range": validator }, 200, null],
  ];
  for (const [name, headers, status, contentRange] of cases) {
    const response = await get(headers);
    assert.equal(response.status, status, name);
    assert.equal(response.headers.get("content-range"), contentRange, name);
    assert.equal(response.headers.get("etag"), validator, name);
    assert.ok(!(response.headers.get("etag") ?? "").includes(REVISION));
    await drain(response);
  }
  // Without a validator no If-Range can match: the full response, as before.
  const bare = await deliverObject(new Request("https://example.test/x", { headers: { Range: "bytes=10-19", "If-Range": validator } }),
    fakeStorage(1000).object, { limiter: limiter() });
  assert.equal(bare.status, 200);
  assert.equal(bare.headers.get("etag"), null);
  await drain(bare);
});

test("a download cut by an idle client resumes with Range and If-Range into identical bytes", async () => {
  const clock = manualClock();
  const total = 3 * MB;
  const validator = renditionValidator(KEY, REVISION, total);
  const source = () => ({ ...fakeStorage(total).object, validator });
  const first = await deliverObject(req(), source(), { limiter: limiter(), schedule: clock.schedule, idleTimeoutMs: 30_000, maxTransferMs: 900_000 });
  assert.equal(first.headers.get("etag"), validator);
  const reader = first.body!.getReader();
  const received: Uint8Array[] = [];
  let have = 0;
  while (have < 1_000_000) {
    const { value } = await reader.read();
    received.push(value!);
    have += value!.byteLength;
  }
  clock.fire(30_000); // the client stops reading
  await assert.rejects(reader.read(), /stopped reading/);
  const partial = Buffer.concat(received);
  const resumed = await deliverObject(
    new Request("https://example.test/x", { headers: { Range: `bytes=${partial.length}-`, "If-Range": first.headers.get("etag")! } }),
    source(), { limiter: limiter() });
  assert.equal(resumed.status, 206);
  assert.equal(resumed.headers.get("content-range"), `bytes ${partial.length}-${total - 1}/${total}`);
  const whole = Buffer.concat([partial, Buffer.from(await resumed.arrayBuffer())]);
  assert.equal(whole.length, total);
  const expected = Buffer.alloc(total);
  for (let i = 0; i < total; i++) expected[i] = i % 251;
  assert.ok(whole.equals(expected), "resumed download equals the object");
});

test("an unread response is cut after the idle time, while a steady reader is never cut", async () => {
  const clock = manualClock();
  const { limiter: slots, counts } = countingLimiter();
  const idle = await deliverObject(req(), fakeStorage(5 * MB).object, { limiter: slots, schedule: clock.schedule, idleTimeoutMs: 30_000, maxTransferMs: 900_000 });
  assert.equal(clock.live(30_000).length, 1, "the idle clock runs while the client has not asked for data");
  clock.fire(30_000);
  assert.deepEqual([counts.releases, slots.stats().active], [1, 0]);
  await assert.rejects(idle.body!.getReader().read(), /stopped reading/);

  const live = countingLimiter();
  const polite = await deliverObject(req(), fakeStorage(1 * MB).object, { limiter: live.limiter, schedule: clock.schedule, idleTimeoutMs: 30_000, maxTransferMs: 900_000 });
  const politeReader = polite.body!.getReader();
  let bytes = 0;
  for (;;) {
    const { value, done } = await politeReader.read();
    if (done) break;
    bytes += value.byteLength;
    assert.equal(clock.live(30_000).length >= 1, true);
  }
  assert.equal(bytes, 1 * MB);
  assert.deepEqual([live.counts.releases, live.limiter.stats().active], [1, 0]);
});

test("the transfer deadline scales with size at a 256 KiB/s floor, within the admission limits", () => {
  assert.equal(transferDeadlineMs(100), 61_000);
  assert.equal(transferDeadlineMs(150_000_000), 60_000 + Math.ceil(150_000_000 / 262_144) * 1000);
  assert.ok(transferDeadlineMs(150_000_000) > 600_000 && transferDeadlineMs(150_000_000) < 900_000);
  assert.equal(transferDeadlineMs(10 ** 12), 900_000, "never longer than 15 minutes");
  assert.ok(transferDeadlineMs(1) < transferDeadlineMs(50 * MB));
});

test("the delivery routes never buffer a whole object", () => {
  for (const route of ["src/app/api/media/[id]/route.ts", "src/app/api/landing-clip/[id]/route.ts", "src/lib/media/stream-delivery.ts"]) {
    const source = readFileSync(new URL(`../${route}`, import.meta.url), "utf8");
    const code = source.replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\.arrayBuffer\(\)|\.blob\(\)|\.download\(|createSignedUrl/, route);
  }
});
