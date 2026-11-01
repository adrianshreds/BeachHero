import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runBulkUploadJobs } from "../src/lib/media/bulk-queue.ts";

describe("runBulkUploadJobs", () => {
  it("continues after known failures and unexpected throws", async () => {
    const results: Array<{ id: string; ok: boolean; message?: string }> = [];
    let settled = false;

    await runBulkUploadJobs({
      jobs: [{ id: "ok" }, { id: "fail" }, { id: "throw" }, { id: "ok2" }],
      concurrency: 2,
      upload: async (job) => {
        if (job.id === "fail") {
          return { ok: false, message: "known failure" };
        }
        if (job.id === "throw") {
          throw new Error("boom");
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { ok: true, mediaId: `media-${job.id}` };
      },
      onItemResult: (job, result) => {
        results.push({
          id: job.id,
          ok: result.ok,
          message: result.ok ? undefined : result.message,
        });
      },
      onSettled: () => {
        settled = true;
      },
    });

    assert.equal(settled, true);
    assert.equal(results.length, 4);
    assert.deepEqual(
      results.map((r) => r.id).sort(),
      ["fail", "ok", "ok2", "throw"],
    );
    assert.equal(results.find((r) => r.id === "ok")?.ok, true);
    assert.equal(results.find((r) => r.id === "ok2")?.ok, true);
    assert.equal(results.find((r) => r.id === "fail")?.ok, false);
    assert.match(
      results.find((r) => r.id === "throw")?.message ?? "",
      /boom/,
    );
  });

  it("always settles even when every job throws", async () => {
    let settled = false;
    const outcomes: boolean[] = [];

    await runBulkUploadJobs({
      jobs: [{ id: "a" }, { id: "b" }],
      concurrency: 2,
      upload: async () => {
        throw new Error("network down");
      },
      onItemResult: (_job, result) => {
        outcomes.push(result.ok);
      },
      onSettled: () => {
        settled = true;
      },
    });

    assert.equal(settled, true);
    assert.deepEqual(outcomes, [false, false]);
  });
});
