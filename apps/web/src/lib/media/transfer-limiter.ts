export type TransferLease = { release(): void };

export type TransferLimits = {
  /** Transfers allowed at once, across every route that shares the limiter. */
  maxActive: number;
  /** Bytes the active transfers may have in flight together. */
  maxBytes: number;
  /** Most one transfer is charged, so a long open-ended range cannot starve the rest. */
  chargeCap: number;
};

/**
 * Bounds concurrent media transfers. A lease is held from the moment a transfer
 * is admitted until its stream ends, is cancelled or fails; release is
 * idempotent. The byte budget applies only while other transfers are active, so
 * one request is always admitted and the budget never blocks a lone transfer.
 * Callers answer a refused lease with 503 and Retry-After.
 */
export function createTransferLimiter(limits: TransferLimits) {
  let active = 0;
  let charged = 0;
  return {
    acquire(bytes: number): TransferLease | null {
      const charge = Math.min(Math.max(Math.trunc(bytes), 1), limits.chargeCap);
      if (active >= limits.maxActive) return null;
      if (active > 0 && charged + charge > limits.maxBytes) return null;
      active += 1;
      charged += charge;
      let released = false;
      return {
        release() {
          if (released) return;
          released = true;
          active -= 1;
          charged -= charge;
        },
      };
    },
    stats: () => ({ active, charged }),
  };
}

export type TransferLimiter = ReturnType<typeof createTransferLimiter>;

export const MEDIA_TRANSFER_LIMITS: TransferLimits = {
  maxActive: 8,
  maxBytes: 96 * 1024 * 1024,
  chargeCap: 16 * 1024 * 1024,
};

const SHARED = Symbol.for("beachhero.media.transferLimiter");

/** One limiter per server process, shared by /api/media and /api/landing-clip. */
export function mediaTransferLimiter(): TransferLimiter {
  const holder = globalThis as unknown as Record<symbol, TransferLimiter | undefined>;
  return (holder[SHARED] ??= createTransferLimiter(MEDIA_TRANSFER_LIMITS));
}
