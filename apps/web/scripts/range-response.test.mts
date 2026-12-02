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
