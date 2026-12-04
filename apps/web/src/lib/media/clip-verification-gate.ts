import { MAX_UPLOAD_BYTES } from "./rules.ts";

export function createClipVerificationGate<T>(maxJobs: number, maxBytes: number, busy: T) {
  const pending = new Map<string, Promise<T>>();
  let activeBytes = 0;
  return (revision: string, bytes: number, work: () => Promise<T>): Promise<T> => {
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_UPLOAD_BYTES) return Promise.resolve(busy);
    const existing = pending.get(revision);
    if (existing) return existing;
    if (pending.size >= maxJobs || activeBytes + bytes > maxBytes) return Promise.resolve(busy);
    activeBytes += bytes;
    const job = Promise.resolve().then(work).finally(() => {
      pending.delete(revision);
      activeBytes -= bytes;
    });
    pending.set(revision, job);
    return job;
  };
}
