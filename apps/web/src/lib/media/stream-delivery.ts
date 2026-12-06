import { mediaHeaders, resolveRange, unsatisfiableResponse } from "./range-response.ts";
import type { TransferLimiter, TransferLease } from "./transfer-limiter.ts";

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };

/** One validated, authorized stored object. Nothing here names its owner. */
export type DeliveryObject = {
  contentType: string;
  /** Validated length in bytes. */
  length: number;
  /** Strong validator of the validated revision, quoted, when one was recorded. */
  etag?: string;
  /** Opens the upstream byte range [start, end] inclusive, or the whole object. */
  open(range: { start: number; end: number } | null, signal: AbortSignal): Promise<Response>;
};

export type DeliveryOptions = {
  limiter: TransferLimiter;
  headers?: Record<string, string>;
  /** Time allowed until upstream sends response headers. */
  openTimeoutMs?: number;
  /** Longest a transfer may hold its lease. */
  maxTransferMs?: number;
  retryDelayMs?: number;
};

const failure = (status: number, extra: Record<string, string> = {}) =>
  new Response(status === 404 ? null : "Media temporarily unavailable", { status, headers: { ...NO_STORE, ...extra } });

function sameTag(received: string | null, expected: string | undefined) {
  return expected === undefined || (received !== null && received.replace(/^W\//, "") === expected);
}

async function openUpstream(
  object: DeliveryObject, range: { start: number; end: number } | null, signal: AbortSignal, options: DeliveryOptions,
) {
  // One retry, only for failures that happen before any byte is sent downstream.
  for (let attempt = 0; ; attempt += 1) {
    const opening = AbortSignal.any([signal, AbortSignal.timeout(options.openTimeoutMs ?? 15_000)]);
    try {
      const response = await object.open(range, opening);
      if (response.status < 500 && response.status !== 429 || attempt > 0) return response;
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (signal.aborted || attempt > 0) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 150));
    if (signal.aborted) throw signal.reason;
  }
}

/** Counts and bounds the upstream bytes and releases the lease on end, cancel or error. */
function guardedBody(
  upstream: ReadableStream<Uint8Array>, expected: number, lease: TransferLease, abort: (reason?: unknown) => void,
  timer: ReturnType<typeof setTimeout>,
) {
  const reader = upstream.getReader();
  let sent = 0;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    lease.release();
  };
  return {
    finish,
    body: new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await reader.read();
          if (done) {
            finish();
            if (sent === expected) controller.close();
            else controller.error(new Error("Upstream ended early"));
            return;
          }
          sent += value.byteLength;
          if (sent > expected) throw new Error("Upstream sent too many bytes");
          controller.enqueue(value);
        } catch (error) {
          finish();
          abort(error);
          await reader.cancel().catch(() => undefined);
          controller.error(error);
        }
      },
      async cancel(reason) {
        finish();
        abort(reason);
        await reader.cancel(reason).catch(() => undefined);
      },
    }, { highWaterMark: 0 }),
  };
}

/**
 * Streams only the requested bytes of an already authorized object.
 * 200 and 206 stream straight from Storage; 416 never contacts Storage; a
 * refused transfer slot answers 503 with Retry-After. The slot is held until
 * the stream ends, is cancelled or errors, and until the client disconnects.
 */
export async function deliverObject(request: Request, object: DeliveryObject, options: DeliveryOptions): Promise<Response> {
  const range = resolveRange(request, object.length);
  const headers = mediaHeaders(object.contentType, object.length);
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);
  if (range.kind === "unsatisfiable") return unsatisfiableResponse(headers, object.length);

  const wanted = range.kind === "partial" ? { start: range.start, end: range.end } : null;
  const count = wanted ? wanted.end - wanted.start + 1 : object.length;
  if (range.kind === "partial") {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${object.length}`);
    headers.set("Content-Length", String(count));
  }
  if (request.method === "HEAD") return new Response(null, { status: wanted ? 206 : 200, headers });

  const lease = options.limiter.acquire(count);
  if (!lease) return failure(503, { "Retry-After": "1" });

  const controller = new AbortController();
  const abort = (reason?: unknown) => controller.abort(reason);
  const timer = setTimeout(() => abort(new Error("Transfer took too long")), options.maxTransferMs ?? 300_000);
  timer.unref?.();
  const open: { guard?: ReturnType<typeof guardedBody> } = {};
  const stop = () => { abort(request.signal.reason); open.guard?.finish(); lease.release(); clearTimeout(timer); };
  if (request.signal.aborted) { stop(); return failure(499); }
  request.signal.addEventListener("abort", stop, { once: true });

  let upstream: Response;
  try {
    upstream = await openUpstream(object, wanted, controller.signal, options);
  } catch {
    stop();
    return failure(502);
  }

  const status = upstream.status;
  const lengthHeader = upstream.headers.get("content-length");
  const encoding = upstream.headers.get("content-encoding");
  const gone = status === 404 || status === 403 || status === 400;
  const expectedStatus = wanted ? 206 : 200;
  const contentRange = wanted ? `bytes ${wanted.start}-${wanted.end}/${object.length}` : null;
  const valid = status === expectedStatus && upstream.body !== null &&
    lengthHeader === String(count) && (encoding === null || encoding === "identity") &&
    (contentRange === null || upstream.headers.get("content-range") === contentRange) &&
    sameTag(upstream.headers.get("etag"), object.etag);
  if (!valid || !upstream.body) {
    await upstream.body?.cancel().catch(() => undefined);
    stop();
    request.signal.removeEventListener("abort", stop);
    // A missing or replaced revision is unavailable now; anything else is a bad gateway.
    return failure(gone ? 404 : 502);
  }

  open.guard = guardedBody(upstream.body, count, lease, abort, timer);
  return new Response(open.guard.body, { status: wanted ? 206 : 200, headers });
}

export type ObjectBytes = { ok: true; bytes: Uint8Array } | { ok: false; status: 404 | 413 | 502 | 503 };

/**
 * Reads a whole object into memory for rendering (never for delivery). It holds
 * a transfer slot like any other transfer and refuses objects over maxBytes
 * before any byte is fetched.
 */
export async function readObjectBytes(
  object: DeliveryObject, options: DeliveryOptions & { maxBytes: number; signal: AbortSignal },
): Promise<ObjectBytes> {
  if (object.length > options.maxBytes) return { ok: false, status: 413 };
  const lease = options.limiter.acquire(object.length);
  if (!lease) return { ok: false, status: 503 };
  const controller = new AbortController();
  const stop = () => controller.abort(options.signal.reason);
  options.signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Transfer took too long")), options.maxTransferMs ?? 60_000);
  try {
    const upstream = await openUpstream(object, null, controller.signal, options);
    const encoding = upstream.headers.get("content-encoding");
    if (upstream.status !== 200 || !upstream.body || upstream.headers.get("content-length") !== String(object.length) ||
        (encoding !== null && encoding !== "identity") || !sameTag(upstream.headers.get("etag"), object.etag)) {
      await upstream.body?.cancel().catch(() => undefined);
      return { ok: false, status: [400, 403, 404].includes(upstream.status) ? 404 : 502 };
    }
    const bytes = new Uint8Array(object.length);
    const reader = upstream.body.getReader();
    let received = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.byteLength > object.length - received) return { ok: false, status: 502 };
        bytes.set(value, received);
        received += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return received === object.length ? { ok: true, bytes } : { ok: false, status: 502 };
  } catch {
    return { ok: false, status: 502 };
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", stop);
    lease.release();
  }
}
