/**
 * HERO-19 ops: purge Storage bytes for expired retention events.
 * Deletes the quarantine key when quarantine completed, otherwise the original
 * key when quarantine never finished. Legacy HERO-15 `.revoked-*` orphans are
 * handled by `npm run ops:reconcile-quarantine` (see MEDIA_TAKEDOWN_RETENTION.md).
 *
 * Provisional policy: appeal window is 30 days. Scheduling on hosted infra is
 * out of scope (HERO-22). Run manually against local or approved environments:
 *
 *   cd apps/web && npm run ops:purge-revoked-media
 *
 * Requires SUPABASE_SERVICE_ROLE_KEY (never ship this to the browser).
 * Idempotent and safe to re-run. Never deletes active approved content.
 *
 * Physical deletes go through the Storage API only. SQL
 * list_revoked_media_due_for_purge lists candidates;
 * complete_revoked_media_purge records completion for exact successes.
 */
import { createClient } from "@supabase/supabase-js";
import { purgeAllRevokedMediaDue } from "./lib/purge-revoked-media.ts";

const url =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!serviceKey) {
  console.error("SUPABASE_SERVICE_ROLE_KEY is required");
  process.exit(1);
}

const limit = Number(process.env.PURGE_LIMIT ?? "100");
const dryRun = process.env.PURGE_DRY_RUN === "1";

const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let summary;
try {
  summary = await purgeAllRevokedMediaDue(admin, {
    limit: Number.isFinite(limit) ? limit : 100,
    dryRun,
  });
} catch (err) {
  console.error(
    err instanceof Error ? err.message : "purge failed with unknown error",
  );
  process.exit(1);
}

const listed = summary.batches.reduce((n, b) => n + b.listed.length, 0);
console.log(
  `Due for purge: ${listed} object(s) across ${summary.batches.length} batch(es)${dryRun ? " (dry-run)" : ""}`,
);

for (const batch of summary.batches) {
  for (const row of batch.listed) {
    console.log(
      `- ${row.source} bucket=${row.storage_bucket} path=<redacted> event=${row.event_id ?? "orphan"}`,
    );
  }
  for (const failure of batch.failures) {
    console.error(
      `  FAIL event=${failure.event_id ?? "orphan"} source=${failure.source}: ${failure.error}`,
    );
  }
}

if (dryRun) {
  console.log("Dry-run complete (no deletions).");
  process.exit(0);
}

console.log(
  `Done. Storage removes confirmed: ${summary.totalRemoved}. Events marked purged: ${summary.totalCompletedEvents}.`,
);

if (summary.failures.length > 0) {
  console.error(
    `Purge incomplete: ${summary.failures.length} object(s) left eligible for retry.`,
  );
  process.exit(1);
}
