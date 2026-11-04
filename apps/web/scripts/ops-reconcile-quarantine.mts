/**
 * HERO-19 ops: retry pending Storage API quarantines, resume restoring
 * reinstatements, and reconcile legacy HERO-15 `.revoked-*` cleanup rows.
 *
 *   cd apps/web && npm run ops:reconcile-quarantine
 *
 * Requires SUPABASE_SERVICE_ROLE_KEY. Exits non-zero when any retry fails.
 * Idempotent and safe to re-run.
 */
import { createClient } from "@supabase/supabase-js";
import {
  reconcileLegacyRevokedMetadata,
  reconcilePendingQuarantines,
  reconcilePendingReinstatements,
} from "../src/lib/media/quarantine-storage.ts";

const url =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!serviceKey) {
  console.error("SUPABASE_SERVICE_ROLE_KEY is required");
  process.exit(1);
}

const limit = Number(process.env.QUARANTINE_LIMIT ?? "100");
const dryRun = process.env.QUARANTINE_DRY_RUN === "1";
const skipLegacy = process.env.SKIP_LEGACY_RECONCILE === "1";

const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let pendingSummary;
try {
  pendingSummary = await reconcilePendingQuarantines(admin, {
    limit: Number.isFinite(limit) ? limit : 100,
    dryRun,
  });
} catch (err) {
  console.error(
    err instanceof Error ? err.message : "quarantine reconcile failed",
  );
  process.exit(1);
}

console.log(
  `Pending quarantine: ${pendingSummary.listed.length} event(s)${dryRun ? " (dry-run)" : ""}`,
);
for (const row of pendingSummary.listed) {
  console.log(
    `- event=${row.event_id} type=${row.event_type} bucket=${row.storage_bucket}`,
  );
}
for (const failure of pendingSummary.failures) {
  console.error(
    `  FAIL quarantine event=${failure.event_id}: ${failure.error}`,
  );
}
if (!dryRun) {
  console.log(`Quarantine completed: ${pendingSummary.completed.length}`);
}

let reinstateSummary;
try {
  reinstateSummary = await reconcilePendingReinstatements(admin, {
    limit: Number.isFinite(limit) ? limit : 100,
    dryRun,
  });
} catch (err) {
  console.error(
    err instanceof Error ? err.message : "reinstatement reconcile failed",
  );
  process.exit(1);
}

console.log(
  `Pending reinstatement: ${reinstateSummary.listed.length} event(s)${dryRun ? " (dry-run)" : ""}`,
);
for (const eventId of reinstateSummary.abandoned) {
  console.log(`- abandoned stale restoring event=${eventId}`);
}
for (const failure of reinstateSummary.failures) {
  console.error(
    `  FAIL reinstate event=${failure.event_id}: ${failure.error}`,
  );
}
if (!dryRun) {
  console.log(`Reinstatement completed: ${reinstateSummary.completed.length}`);
  console.log(`Reinstatement abandoned: ${reinstateSummary.abandoned.length}`);
}

let legacyFailures = 0;
if (!skipLegacy) {
  let legacySummary;
  try {
    legacySummary = await reconcileLegacyRevokedMetadata(admin, {
      limit: Number.isFinite(limit) ? limit : 100,
      dryRun,
    });
  } catch (err) {
    console.error(
      err instanceof Error ? err.message : "legacy reconcile failed",
    );
    process.exit(1);
  }

  console.log(
    `Legacy .revoked-* candidates: ${legacySummary.listed.length}${dryRun ? " (dry-run)" : ""}`,
  );
  for (const row of legacySummary.skipped) {
    console.log(
      `- SKIP ${row.bucket_id} reason=${row.skip_reason ?? "unknown"}`,
    );
  }
  for (const failure of legacySummary.failures) {
    legacyFailures += 1;
    console.error(
      `  FAIL legacy ${rowLabel(failure)}: ${failure.error}`,
    );
  }
  if (!dryRun) {
    console.log(`Legacy purged: ${legacySummary.purged.length}`);
  }
}

if (dryRun) {
  console.log("Dry-run complete (no Storage moves/deletes).");
  process.exit(0);
}

const failed =
  pendingSummary.failures.length +
  reinstateSummary.failures.length +
  legacyFailures;
if (failed > 0) {
  console.error(
    `Reconcile incomplete: ${failed} failure(s) left eligible for retry.`,
  );
  process.exit(1);
}

console.log("Reconcile complete.");

function rowLabel(failure: {
  bucket_id: string;
  revoked_name: string;
}): string {
  return `bucket=${failure.bucket_id} revoked=<redacted>`;
}
