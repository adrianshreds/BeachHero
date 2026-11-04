/**
 * HERO-19 ops: purge Storage bytes for expired media takedowns / .revoked-* orphans.
 *
 * Provisional policy: appeal window is 30 days. Scheduling on hosted infra is
 * out of scope (HERO-22). Run manually against local or approved environments:
 *
 *   cd apps/web && npm run ops:purge-revoked-media
 *
 * Requires SUPABASE_SERVICE_ROLE_KEY (never ship this to the browser).
 * Idempotent and safe to re-run. Never deletes active approved content.
 */
import { createClient } from "@supabase/supabase-js";

const url =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!serviceKey) {
  console.error("SUPABASE_SERVICE_ROLE_KEY is required");
  process.exit(1);
}

const limit = Number(process.env.PURGE_LIMIT ?? "100");
const dryRun = process.env.PURGE_DRY_RUN === "1";

type DueRow = {
  event_id: string | null;
  media_asset_id: string | null;
  storage_bucket: string;
  storage_path: string;
  taken_down_at: string;
  reinstate_deadline_at: string;
  source: string;
};

const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const listed = await admin.rpc("list_revoked_media_due_for_purge", {
  p_limit: Number.isFinite(limit) ? limit : 100,
});

if (listed.error) {
  console.error("list_revoked_media_due_for_purge failed:", listed.error.message);
  process.exit(1);
}

const rows = (listed.data ?? []) as DueRow[];
console.log(`Due for purge: ${rows.length} object(s)${dryRun ? " (dry-run)" : ""}`);

const completedEventIds: string[] = [];
let removed = 0;

for (const row of rows) {
  console.log(
    `- ${row.source} bucket=${row.storage_bucket} path=<redacted> event=${row.event_id ?? "orphan"}`,
  );

  if (dryRun) continue;

  const del = await admin.storage
    .from(row.storage_bucket)
    .remove([row.storage_path]);
  if (del.error) {
    // Object may already be gone; continue and still mark the event purged.
    console.warn(
      `  storage remove warning: ${del.error.message} (continuing)`,
    );
  } else {
    removed += 1;
  }

  if (row.event_id) {
    completedEventIds.push(row.event_id);
  }
}

if (!dryRun) {
  // Prefer the SQL purge helper for idempotent DB + orphan cleanup when available.
  const sqlPurge = await admin.rpc("purge_expired_revoked_media_storage", {
    p_limit: Number.isFinite(limit) ? limit : 100,
  });
  if (sqlPurge.error) {
    console.warn(
      "purge_expired_revoked_media_storage warning:",
      sqlPurge.error.message,
    );
    if (completedEventIds.length > 0) {
      const marked = await admin.rpc("complete_revoked_media_purge", {
        p_event_ids: completedEventIds,
      });
      if (marked.error) {
        console.error(
          "complete_revoked_media_purge failed:",
          marked.error.message,
        );
        process.exit(1);
      }
      console.log(`Marked purged events: ${marked.data}`);
    }
  } else {
    const purged = (sqlPurge.data ?? []) as unknown[];
    console.log(`SQL purge rows processed: ${purged.length}`);
  }
}

console.log(
  dryRun
    ? "Dry-run complete (no deletions)."
    : `Done. Storage remove attempts: ${removed}.`,
);
