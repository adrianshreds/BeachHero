import { mediaHeaders, resolveRange, unsatisfiableResponse } from "./range-response.ts";
import type { TransferLease, TransferLimiter } from "./transfer-limiter.ts";

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };

/** One validated, authorized stored object. Nothing here names its owner. */
export type DeliveryObject = {
  contentType: string;
  /** Validated length in bytes. */
  length: number;
  /** Strong validator of the validated revision, quoted, when one was recorded. */
  etag?: string;
  /** Opaque client-facing validator (ETag, If-Range). Never the source revision or path. */
  validator?: string;
  /**
   * Opens the upstream byte range [start, end] inclusive, or the whole object.
   * The signal stays attached to the response body: aborting it cancels the read.
   */
  open(range: { start: number; end: number } | null, signal: AbortSignal): Promise<Response>;
};

/** Starts a timer and returns its canceller. Injectable so tests control time. */
export type Scheduler = (fire: () => void, milliseconds: number) => () => void;

const realScheduler: Scheduler = (fire, milliseconds) => {
  const timer = setTimeout(fire, milliseconds);
  timer.unref?.();
  return () => clearTimeout(timer);
};

export type DeliveryOptions = {
  limiter: TransferLimiter;
  headers?: Record<string, string>;
  /** Time allowed until Storage sends response headers. It ends when they arrive. */
  openTimeoutMs?: number;
  /** Longest a transfer may hold its slot. Defaults to transferDeadlineMs(bytes). */
  maxTransferMs?: number;
  /** Longest the client may leave the response unread before the transfer is cut. */
  idleTimeoutMs?: number;
  retryDelayMs?: number;
  schedule?: Scheduler;
};

const MIN_RATE_BYTES_PER_SECOND = 256 * 1024;

/**
 * How long one transfer may hold an admission slot: a minute plus the time the
 * bytes take at a floor of 256 KiB/s, at most 15 minutes. A 100 byte range gets
 * about a minute, a full 150 MB clip about 10.5 minutes. A slower client is cut
 * and resumes with Range and If-Range.
 */
export function transferDeadlineMs(bytes: number): number {
  return Math.min(900_000, 60_000 + Math.ceil(bytes / MIN_RATE_BYTES_PER_SECOND) * 1000);
}

const failure = (status: number, extra: Record<string, string> = {}) =>
  new Response(status === 404 ? null : "Media temporarily unavailable", { status, headers: { ...NO_STORE, ...extra } });

function sameTag(received: string | null, expected: string | undefined) {
  return expected === undefined || (received !== null && received.replace(/^W\//, "") === expected);
}

/**
 * One admitted transfer. Every way it can end (last byte, client cancel, client
 * disconnect, deadline, upstream error) goes through end() or fail(); whichever
 * comes first wins and the rest do nothing, so the slot is released exactly once
 * and nothing keeps running afterwards.
 */
class Transfer {
  readonly controller = new AbortController();
  private settled = false;
  private cancels: (() => void)[] = [];
  private upstream?: ReadableStreamDefaultReader<Uint8Array>;
  private downstream?: ReadableStreamDefaultController<Uint8Array>;

  private readonly lease: TransferLease;
  constructor(lease: TransferLease) { this.lease = lease; }

  get signal() { return this.controller.signal; }
  get ended() { return this.settled; }
  /** Set once the deadline, not the client, ended the transfer. */
  expired = false;

  onEnd(cancel: () => void) {
    if (this.settled) cancel();
    else this.cancels.push(cancel);
  }
  bind(upstream: ReadableStreamDefaultReader<Uint8Array>) { this.upstream = upstream; }
  setDownstream(downstream: ReadableStreamDefaultController<Uint8Array>) { this.downstream = downstream; }

  private settle(): boolean {
    if (this.settled) return false;
    this.settled = true;
    for (const cancel of this.cancels.splice(0)) cancel();
    this.lease.release();
    return true;
  }

  /** The last expected byte was delivered. */
  end() { this.settle(); }

  /** Stops everything: Storage read, the pending read, the response stream and the slot. */
  fail(reason: unknown) {
    if (!this.settle()) return;
    this.controller.abort(reason);
    this.upstream?.cancel(reason).catch(() => undefined);
    try { this.downstream?.error(reason); } catch { /* already closed or cancelled */ }
  }
}

/** Retries once, and only for a failure before any byte is sent downstream. */
async function openUpstream(
  object: DeliveryObject, range: { start: number; end: number } | null, signal: AbortSignal,
  options: DeliveryOptions, schedule: Scheduler,
) {
  for (let attempt = 0; ; attempt += 1) {
    // The opening timer lives only until headers arrive. It aborts this attempt
    // alone; the body keeps the caller's signal, so cancellation and the transfer
    // deadline still reach it, and nothing else ends it.
    const opening = new AbortController();
    const cancelTimer = schedule(() => opening.abort(new Error("Storage did not answer in time")), options.openTimeoutMs ?? 15_000);
    try {
      const response = await object.open(range, AbortSignal.any([signal, opening.signal]));
      cancelTimer();
      if (response.status < 500 && response.status !== 429 || attempt > 0) return response;
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      cancelTimer();
      if (signal.aborted || attempt > 0) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 150));
    if (signal.aborted) throw signal.reason;
  }
}

/**
 * Streams only the requested bytes of an already authorized object.
 * 200 and 206 stream straight from Storage; 416 never contacts Storage; a
 * refused transfer slot answers 503 with Retry-After. The slot is held until
 * the stream ends, is cancelled or errors, the client disconnects, or the
 * transfer deadline passes, even if the client never reads again.
 */
export async function deliverObject(request: Request, object: DeliveryObject, options: DeliveryOptions): Promise<Response> {
  const schedule = options.schedule ?? realScheduler;
  const range = resolveRange(request, object.length, object.validator);
  const headers = mediaHeaders(object.contentType, object.length);
  if (object.validator) headers.set("ETag", object.validator);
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

  const transfer = new Transfer(lease);
  const onAbort = () => transfer.fail(request.signal.reason ?? new Error("Client disconnected"));
  request.signal.addEventListener("abort", onAbort, { once: true });
  transfer.onEnd(() => request.signal.removeEventListener("abort", onAbort));
  transfer.onEnd(schedule(() => { transfer.expired = true; transfer.fail(new Error("Transfer took too long")); }, options.maxTransferMs ?? transferDeadlineMs(count)));
  if (request.signal.aborted) {
    onAbort();
    return failure(499);
  }

  let upstream: Response;
  try {
    upstream = await openUpstream(object, wanted, transfer.signal, options, schedule);
  } catch {
    transfer.fail(new Error("Storage did not open"));
    return failure(transfer.expired ? 504 : 502);
  }
  if (transfer.ended) {
    // The deadline or the client ended the transfer while Storage was answering.
    await upstream.body?.cancel().catch(() => undefined);
    return failure(transfer.expired ? 504 : 502);
  }

  const status = upstream.status;
  const lengthHeader = upstream.headers.get("content-length");
  const encoding = upstream.headers.get("content-encoding");
  const gone = status === 404 || status === 403 || status === 400;
  const contentRange = wanted ? `bytes ${wanted.start}-${wanted.end}/${object.length}` : null;
  const valid = status === (wanted ? 206 : 200) && upstream.body !== null &&
    lengthHeader === String(count) && (encoding === null || encoding === "identity") &&
    (contentRange === null || upstream.headers.get("content-range") === contentRange) &&
    sameTag(upstream.headers.get("etag"), object.etag);
  if (!valid || !upstream.body) {
    await upstream.body?.cancel().catch(() => undefined);
    transfer.fail(new Error("Storage answered unexpectedly"));
    // A missing or replaced revision is unavailable now; anything else is a bad gateway.
    return failure(gone ? 404 : 502);
  }

  const reader = upstream.body.getReader();
  let sent = 0;
  transfer.bind(reader);
  // A client that stops reading is not served for the whole deadline: the clock below runs
  // only while a chunk waits for the client, and a player that pauses simply reconnects.
  let stopIdle = () => undefined as void;
  const startIdle = () => {
    stopIdle();
    stopIdle = schedule(() => transfer.fail(new Error("Client stopped reading")), options.idleTimeoutMs ?? 30_000);
  };
  transfer.onEnd(() => stopIdle());
  const body = new ReadableStream<Uint8Array>({
    start(controller) { transfer.setDownstream(controller); startIdle(); },
    async pull(controller) {
      stopIdle();
      try {
        const { value, done } = await reader.read();
        // The deadline, a disconnect or a cancel may have ended the transfer while this read waited.
        if (transfer.ended) return;
        if (done) {
          if (sent !== count) return transfer.fail(new Error("Upstream ended early"));
          transfer.end();
          controller.close();
          return;
        }
        sent += value.byteLength;
        if (sent > count) return transfer.fail(new Error("Upstream sent too many bytes"));
        controller.enqueue(value);
        startIdle();
      } catch (error) {
        transfer.fail(error);
      }
    },
    cancel(reason) { transfer.fail(reason ?? new Error("Client cancelled")); },
  }, { highWaterMark: 0 });
  return new Response(body, { status: wanted ? 206 : 200, headers });
}

export type ObjectBytes = { ok: true; bytes: Uint8Array } | { ok: false; status: 404 | 413 | 502 | 503 | 504 };

/**
 * Reads a whole object into memory for rendering (never for delivery). It holds
 * a transfer slot like any other transfer, ends at the deadline, and refuses
 * objects over maxBytes before any byte is fetched.
 */
export async function readObjectBytes(
  object: DeliveryObject, options: DeliveryOptions & { maxBytes: number; signal: AbortSignal },
): Promise<ObjectBytes> {
  if (object.length > options.maxBytes) return { ok: false, status: 413 };
  const lease = options.limiter.acquire(object.length);
  if (!lease) return { ok: false, status: 503 };
  const schedule = options.schedule ?? realScheduler;
  const transfer = new Transfer(lease);
  const onAbort = () => transfer.fail(options.signal.reason ?? new Error("Caller cancelled"));
  options.signal.addEventListener("abort", onAbort, { once: true });
  transfer.onEnd(() => options.signal.removeEventListener("abort", onAbort));
  transfer.onEnd(schedule(() => { transfer.expired = true; transfer.fail(new Error("Transfer took too long")); }, options.maxTransferMs ?? 60_000));
  if (options.signal.aborted) {
    onAbort();
    return { ok: false, status: 502 };
  }
  const result = await (async (): Promise<ObjectBytes> => {
    try {
      const upstream = await openUpstream(object, null, transfer.signal, options, schedule);
      const encoding = upstream.headers.get("content-encoding");
      if (transfer.ended || upstream.status !== 200 || !upstream.body || upstream.headers.get("content-length") !== String(object.length) ||
          (encoding !== null && encoding !== "identity") || !sameTag(upstream.headers.get("etag"), object.etag)) {
        await upstream.body?.cancel().catch(() => undefined);
        return { ok: false, status: transfer.expired ? 504 : [400, 403, 404].includes(upstream.status) ? 404 : 502 };
      }
      const bytes = new Uint8Array(object.length);
      const reader = upstream.body.getReader();
      transfer.bind(reader);
      let received = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (transfer.ended) return { ok: false, status: transfer.expired ? 504 : 502 };
        if (done) break;
        if (value.byteLength > object.length - received) return { ok: false, status: 502 };
        bytes.set(value, received);
        received += value.byteLength;
      }
      return received === object.length ? { ok: true, bytes } : { ok: false, status: 502 };
    } catch {
      return { ok: false, status: transfer.expired ? 504 : 502 };
    }
  })();
  // A complete read has nothing left to cancel. Any other ending stops the read and frees the slot.
  if (result.ok) transfer.end();
  else transfer.fail(new Error("Read failed"));
  return result;
}
