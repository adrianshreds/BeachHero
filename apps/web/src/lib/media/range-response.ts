/** Response formatting only: callers MUST authorize and load these bytes first. */
export function authorizedMediaRangeResponse(
  request: Request,
  bytes: ArrayBuffer,
  contentType: string,
): Response {
  const length = bytes.byteLength;
  if (!Number.isSafeInteger(length)) throw new RangeError("Invalid media buffer length");
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Content-Length": String(length),
  });
  const full = () => new Response(bytes, { status: 200, headers });
  const range = request.headers.get("Range");
  // We have no representation validators to match If-Range. Ignoring Range is
  // the conservative full-response fallback, never a fabricated validator match.
  if (request.method !== "GET" || request.headers.has("If-Range") || !range || range.length > 1024) return full();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  // Unsupported units, malformed and multi-range requests are ignored.
  if (!match || (!match[1] && !match[2])) return full();

  const size = BigInt(length);
  // Constructor constants remain compatible with the repository's ES2017
  // TypeScript target while executing on its modern Node server runtime.
  const zero = BigInt(0);
  const one = BigInt(1);
  let first: bigint;
  let last: bigint;
  if (match[1]) {
    first = BigInt(match[1]);
    last = match[2] ? BigInt(match[2]) : size - one;
    // An explicitly reversed range is invalid, not a valid unsatisfiable range.
    if (match[2] && last < first) return full();
    if (last >= size) last = size - one;
  } else {
    const suffix = BigInt(match[2]);
    first = suffix < size ? size - suffix : zero;
    last = size - one;
    if (suffix === zero) first = size;
  }
  if (size === zero || first >= size) {
    headers.set("Content-Range", `bytes */${length}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }

  // Conversion only after clamping to real safe buffer bounds; never round
  // client-supplied decimal endpoints through floating-point arithmetic.
  const start = Number(first);
  const count = Number(last - first + one);
  headers.set("Content-Range", `bytes ${first}-${last}/${length}`);
  headers.set("Content-Length", String(count));
  // No full-buffer slice here, but upstream and Response still buffer/copy bytes.
  return new Response(new Uint8Array(bytes, start, count), { status: 206, headers });
}
