// An upload may not occupy its slot forever. Every upload gets an absolute deadline that scales
// with its declared size, and after a short grace period it must keep a minimum speed. A body that
// stalls or crawls is cut off, so a few slow connections cannot hold every upload slot.
//
//   deadline = min(30 min, 60 s + size / minimum speed)      (a full 150 MB clip at 100 KB/s: 26 min)
//   grace    = 30 s, then the average speed so far must stay at or above the minimum
//
// Environment overrides (used by the tests): BEACHHERO_UPLOAD_MIN_BPS, BEACHHERO_UPLOAD_GRACE_MS,
// BEACHHERO_UPLOAD_DEADLINE_MS (a hard cap, never longer than the computed deadline).

export type PacePolicy = { minBytesPerSecond: number; graceMs: number; maxDeadlineMs: number };

const number = (value: string | undefined, fallback: number, min: number, max: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && value !== undefined && value !== "" ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export function pacePolicy(env: Record<string, string | undefined> = process.env): PacePolicy {
  return {
    minBytesPerSecond: number(env.BEACHHERO_UPLOAD_MIN_BPS, 100_000, 1_000, 100_000_000),
    graceMs: number(env.BEACHHERO_UPLOAD_GRACE_MS, 30_000, 100, 600_000),
    maxDeadlineMs: number(env.BEACHHERO_UPLOAD_DEADLINE_MS, 30 * 60_000, 500, 30 * 60_000),
  };
}

export function deadlineFor(size: number, policy: PacePolicy) {
  return Math.min(policy.maxDeadlineMs, 60_000 + (size / policy.minBytesPerSecond) * 1_000);
}

export type Pace = {
  /** Aborts when the deadline passes or the speed falls below the minimum. */
  signal: AbortSignal;
  /** Call with the size of every chunk that arrives. */
  count(bytes: number): void;
  /** Why the signal fired, or null. */
  reason(): "deadline" | "slow" | null;
  stop(): void;
};

export function startPace(size: number, policy: PacePolicy, clock: () => number = Date.now): Pace {
  const controller = new AbortController();
  const started = clock();
  let received = 0;
  let why: "deadline" | "slow" | null = null;
  const fire = (reason: "deadline" | "slow") => {
    if (why) return;
    why = reason;
    controller.abort(new Error(`Upload ${reason}`));
  };
  const deadline = setTimeout(() => fire("deadline"), deadlineFor(size, policy));
  const every = Math.max(50, Math.min(1_000, policy.graceMs / 2));
  const check = setInterval(() => {
    const elapsed = clock() - started;
    if (elapsed >= policy.graceMs && received < size && (received / elapsed) * 1_000 < policy.minBytesPerSecond) fire("slow");
  }, every);
  deadline.unref();
  check.unref();
  const stop = () => { clearTimeout(deadline); clearInterval(check); };
  controller.signal.addEventListener("abort", stop, { once: true });
  return { signal: controller.signal, count: (bytes) => { received += bytes; }, reason: () => why, stop };
}
