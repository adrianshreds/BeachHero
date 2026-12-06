import sharp from "sharp";
import { MAX_INPUT_PIXELS } from "../src/lib/media/photo-input.ts";
import { createPreviewStore, isPreviewSize, PREVIEW_SIZES, renderPreview } from "../src/lib/media/photo-preview.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizedMediaRangeResponse } from "../src/lib/media/range-response.ts";

const bytes = Uint8Array.from([0, 255, 1, 128, 3, 4, 5, 6, 7, 8]).buffer;
const req = (range?: string, ifRange?: string) => {
  const headers = new Headers();
  if (range !== undefined) headers.set("Range", range);
  if (ifRange !== undefined) headers.set("If-Range", ifRange);
  return new Request("https://example.test/api/media/x", { headers });
};

const cases: [string, string, number, number[], string | null][] = [
  ["bounded", "bytes=1-3", 206, [255, 1, 128], "bytes 1-3/10"],
  ["open", "bytes=7-", 206, [6, 7, 8], "bytes 7-9/10"],
  ["suffix", "bytes=-3", 206, [6, 7, 8], "bytes 7-9/10"],
  ["clamped", "bytes=8-999", 206, [7, 8], "bytes 8-9/10"],
  ["start at length", "bytes=10-", 416, [], "bytes */10"],
  ["zero suffix", "bytes=-0", 416, [], "bytes */10"],
  ["reversed falls back", "bytes=4-2", 200, Array.from(new Uint8Array(bytes)), null],
  ["multi-range falls back", "bytes=0-1,4-5", 200, Array.from(new Uint8Array(bytes)), null],
];

for (const [name, range, status, body, contentRange] of cases) {
  test(`range ${name}`, async () => {
    const res = authorizedMediaRangeResponse(req(range), bytes, "video/mp4");
    assert.equal(res.status, status);
    assert.equal(res.headers.get("Content-Range"), contentRange);
    assert.equal(res.headers.get("Accept-Ranges"), "bytes");
    assert.equal(res.headers.get("Cache-Control"), "private, no-store, max-age=0");
    assert.equal(res.headers.get("Content-Type"), "video/mp4");
    assert.deepEqual(Array.from(new Uint8Array(await res.arrayBuffer())), body);
  });
}

test("no Range gives the full body", async () => {
  const res = authorizedMediaRangeResponse(req(), bytes, "image/jpeg");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Length"), "10");
});

test("If-Range is ignored conservatively", () => {
  const res = authorizedMediaRangeResponse(req("bytes=0-0", '"tag"'), bytes, "video/mp4");
  assert.equal(res.status, 200);
});

const noisePhoto = (width: number, height: number) => sharp({
  create: { width, height, channels: 3, background: "#468", noise: { type: "gaussian", mean: 128, sigma: 90 } },
});

test("photo previews stay within their edge and byte bounds, even for incompressible large photos", async () => {
  const source = await noisePhoto(4000, 3000).jpeg({ quality: 95 }).toBuffer();
  for (const size of ["card", "lead"] as const) {
    const output = await renderPreview(source, size, "image/jpeg");
    const { format, width, height } = await sharp(output).metadata();
    assert.equal(format, "webp");
    assert.ok(output.length <= PREVIEW_SIZES[size].maxBytes, `${size} is ${output.length} bytes`);
    assert.ok(Math.max(width!, height!) <= PREVIEW_SIZES[size].edge);
  }
});

test("photo previews apply camera orientation, drop metadata and never enlarge", async () => {
  const source = await noisePhoto(320, 180).jpeg().withExif({ IFD0: { Artist: "synthetic" } }).withMetadata({ orientation: 6 }).toBuffer();
  const { width, height, exif, orientation } = await sharp(await renderPreview(source, "lead", "image/jpeg")).metadata();
  assert.deepEqual([width, height, exif, orientation], [180, 320, undefined, undefined]);
});

test("photo previews refuse oversized pixel counts and bytes that are not an image", async () => {
  const side = Math.ceil(Math.sqrt(MAX_INPUT_PIXELS)) + 8;
  const huge = await sharp({ create: { width: side, height: side, channels: 3, background: "#000" } }).png().toBuffer();
  await assert.rejects(renderPreview(huge, "card", "image/png"), /pixel limit/);
  await assert.rejects(renderPreview(new TextEncoder().encode("not a photo"), "card", "image/jpeg"));
  assert.equal(isPreviewSize("toString"), false);
});

test("the preview store shares identical work, bounds concurrency and queueing, and does not cache failures", async () => {
  const get = createPreviewStore({ maxBytes: 100, ttlMs: 1_000, maxActive: 2, maxQueued: 1 });
  const release: (() => void)[] = [];
  let running = 0, peak = 0, runs = 0;
  const slow = async () => {
    runs++;
    peak = Math.max(peak, ++running);
    await new Promise<void>((resolve) => release.push(resolve));
    running--;
    return Buffer.alloc(10);
  };
  const first = get("a", slow), same = get("a", slow), second = get("b", slow), queued = get("c", slow);
  assert.equal(await get("d", slow), null, "A full queue refuses new work");
  while (runs < 3 || release.length) {
    release.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
  }
  await Promise.all([first, same, second, queued]);
  assert.deepEqual([runs, peak], [3, 2]);
  await assert.rejects(get("broken", async () => { throw new Error("download failed"); }));
  assert.equal((await get("broken", async () => Buffer.from("ok")))?.toString(), "ok");
});

test("the preview store expires entries and evicts the least recently used within its byte budget", async () => {
  let time = 0;
  const get = createPreviewStore({ maxBytes: 20, ttlMs: 100, maxActive: 1, maxQueued: 4, now: () => time });
  const made: string[] = [];
  const load = (key: string) => get(key, async () => { made.push(key); return Buffer.alloc(10); });
  for (const key of ["a", "b", "a", "c", "a", "b"]) await load(key);
  assert.deepEqual(made, ["a", "b", "c", "b"]);
  time = 101;
  await load("a");
  assert.equal(made.at(-1), "a");
});

const swatch = () => sharp({ create: { width: 64, height: 48, channels: 3, background: "#468" } });

test("photo previews accept each upload format only under its own stored content type", async () => {
  const photos = {
    "image/jpeg": await swatch().jpeg().toBuffer(),
    "image/png": await swatch().png().toBuffer(),
    "image/webp": await swatch().webp().toBuffer(),
  };
  for (const [contentType, source] of Object.entries(photos)) {
    const { format, width, height } = await sharp(await renderPreview(source, "card", contentType)).metadata();
    assert.deepEqual([format, width, height], ["webp", 64, 48], contentType);
  }
  await assert.rejects(renderPreview(photos["image/png"], "card", "image/jpeg"), /do not match/);
  await assert.rejects(renderPreview(photos["image/jpeg"], "card", "video/mp4"), /Unsupported photo content type/);
});

test("other image formats have no loader, whatever content type is declared", async () => {
  for (const source of [await swatch().gif().toBuffer(), await swatch().tiff().toBuffer()]) {
    await assert.rejects(sharp(source).metadata(), "The decoder itself must be unavailable");
    await assert.rejects(renderPreview(source, "card", "image/jpeg"));
  }
});
