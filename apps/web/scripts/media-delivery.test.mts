import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { storageObject, strongEtag } from "../src/lib/media/storage-object.ts";
import { deliverObject, readObjectBytes, type DeliveryObject } from "../src/lib/media/stream-delivery.ts";
import { createTransferLimiter } from "../src/lib/media/transfer-limiter.ts";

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
          controller.enqueue(new Uint8Array(size).fill(position % 251));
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

test("the Storage adapter reads only through the authenticated endpoint with a Range and pinned revision", async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const transport: typeof fetch = async (input, init) => {
    seen.push({ url: String(input instanceof Request ? input.url : input), headers: init?.headers as Record<string, string> });
    return new Response(null, { status: 206 });
  };
  const object = storageObject({
    origin: "http://127.0.0.1:54321", apiKey: "public-key", token: async () => "jwt", path: "p/rendition-1.mp4",
    contentType: "video/mp4", length: 10, revision: "rev-1", transport,
  });
  await object.open({ start: 2, end: 5 }, new AbortController().signal);
  assert.equal(seen[0].url, "http://127.0.0.1:54321/storage/v1/object/authenticated/media/p/rendition-1.mp4?versionId=rev-1");
  assert.equal(seen[0].headers.range, "bytes=2-5");
  assert.equal(seen[0].headers.authorization, "Bearer jwt");
  assert.equal(seen[0].headers["accept-encoding"], "identity");
  assert.ok(!/sign|token=/i.test(seen[0].url), "no signed URL");
  assert.equal(strongEtag("W/\"x\""), null);
  assert.equal(strongEtag("abc"), '"abc"');
});

test("the delivery routes never buffer a whole object", () => {
  for (const route of ["src/app/api/media/[id]/route.ts", "src/app/api/landing-clip/[id]/route.ts", "src/lib/media/stream-delivery.ts"]) {
    const source = readFileSync(new URL(`../${route}`, import.meta.url), "utf8");
    const code = source.replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\.arrayBuffer\(\)|\.blob\(\)|\.download\(|createSignedUrl/, route);
  }
});
