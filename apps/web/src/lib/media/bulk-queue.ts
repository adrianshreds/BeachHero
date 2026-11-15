import type { UploadClientResult } from "./upload-client";
export type BulkJobResult = UploadClientResult;

export type BulkUploadJob = {
  id: string;
};

/**
 * Runs bulk uploads with bounded concurrency.
 * Unexpected per-file exceptions are isolated so the rest of the queue continues,
 * and `onSettled` always runs so callers can clear a "running" lock.
 */
export async function runBulkUploadJobs<TJob extends BulkUploadJob>(options: {
  jobs: TJob[];
  concurrency: number;
  upload: (job: TJob) => Promise<BulkJobResult>;
  onItemStart?: (job: TJob) => void;
  onItemResult?: (job: TJob, result: BulkJobResult) => void;
  onSettled?: () => void;
}): Promise<void> {
  const { jobs, concurrency, upload, onItemStart, onItemResult, onSettled } =
    options;
  if (jobs.length === 0) {
    onSettled?.();
    return;
  }

  let cursor = 0;

  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor]!;
      cursor += 1;
      onItemStart?.(job);
      try {
        const result = await upload(job);
        onItemResult?.(job, result);
      } catch (error) {
        onItemResult?.(job, {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Unexpected upload failure.",
        });
      }
    }
  }

  try {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, jobs.length) }, () =>
        worker(),
      ),
    );
  } finally {
    onSettled?.();
  }
}
