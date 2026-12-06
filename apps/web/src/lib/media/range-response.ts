export type ResolvedRange =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number }
  | { kind: "unsatisfiable" };

/**
 * Pure HTTP Range resolution against a validated representation length.
 * Single byte ranges only; unsupported units, malformed, reversed and
 * multi-range requests fall back to the full response. If-Range (RFC 9110
 * 13.1.5) is honoured only for a strong entity tag that equals `validator`; a
 * date, a weak tag, a different tag, or no validator at all gets the full
 * response, so a resumed download can never splice two different revisions.
 */
export function resolveRange(request: Request, length: number, validator?: string): ResolvedRange {
  if (!Number.isSafeInteger(length) || length < 0) throw new RangeError("Invalid media length");
  const range = request.headers.get("Range");
  if (request.method !== "GET" || !range || range.length > 1024) return { kind: "full" };
  const ifRange = request.headers.get("If-Range");
  if (ifRange !== null && (validator === undefined || ifRange.trim() !== validator)) return { kind: "full" };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return { kind: "full" };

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
    if (match[2] && last < first) return { kind: "full" };
    if (last >= size) last = size - one;
  } else {
    const suffix = BigInt(match[2]);
    first = suffix < size ? size - suffix : zero;
    last = size - one;
    if (suffix === zero) first = size;
  }
  if (size === zero || first >= size) return { kind: "unsatisfiable" };
  // Converted only after clamping to the real length; client-supplied decimal
  // endpoints never pass through floating-point arithmetic.
  return { kind: "partial", start: Number(first), end: Number(last) };
}

export function mediaHeaders(contentType: string, length: number): Headers {
  return new Headers({
    "Content-Type": contentType,
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Content-Length": String(length),
  });
}

export function unsatisfiableResponse(headers: Headers, length: number): Response {
  headers.set("Content-Range", `bytes */${length}`);
  headers.set("Content-Length", "0");
  return new Response(null, { status: 416, headers });
}

/** Response formatting only: callers MUST authorize and load these bytes first. */
export function authorizedMediaRangeResponse(
  request: Request,
  bytes: ArrayBuffer,
  contentType: string,
): Response {
  const length = bytes.byteLength;
  const headers = mediaHeaders(contentType, length);
  const range = resolveRange(request, length);
  if (range.kind === "unsatisfiable") return unsatisfiableResponse(headers, length);
  if (range.kind === "full") return new Response(bytes, { status: 200, headers });
  const count = range.end - range.start + 1;
  headers.set("Content-Range", `bytes ${range.start}-${range.end}/${length}`);
  headers.set("Content-Length", String(count));
  return new Response(new Uint8Array(bytes, range.start, count), { status: 206, headers });
}
