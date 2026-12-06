import { parseArgs } from "node:util";
import { Pool } from "pg";
import { betterAuthRuntime } from "../src/lib/better-auth/config.ts";
import { betterAuthDatabaseUrl, fixtureDatabaseUrl } from "../src/lib/loopback-policy.ts";
import { getPublicSupabaseUrl } from "../src/lib/supabase/env.ts";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { isUuid } from "../src/lib/media/rules.ts";

type Candidate = { media_id: string; owner_id: string; state: string };

async function run() {
  const { values } = parseArgs({ options: {
    apply: { type: "boolean" },
    after: { type: "string" },
    limit: { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("Usage: npm run backfill-public-media -- [--apply] [--after MEDIA_UUID] [--limit 1-1000]");
    return 0;
  }
  const limit = Number(values.limit ?? "100");
  if ((values.after !== undefined && !isUuid(values.after)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    console.error("Use a media UUID for --after and an integer from 1 to 1000 for --limit.");
    return 2;
  }

  const database = fixtureDatabaseUrl(process.env.BEACHHERO_BACKFILL_DB_URL ?? "");
  const authDb = betterAuthDatabaseUrl(process.env.BEACHHERO_AUTH_DB_URL ?? "");
  const storage = new URL(getPublicSupabaseUrl());
  if (database.username !== "bh_legacy_backfill" || database.hostname !== authDb.hostname ||
      database.port !== authDb.port || Number(storage.port) + 1 !== Number(database.port)) {
    throw new Error("Use the separate backfill login on the same disposable preview stack.");
  }
  // A runtime worker leases one connection for its admission lock and uses the
  // other to read and finalize. The operator still processes items serially.
  const pool = new Pool({ connectionString: database.href, max: 2, connectionTimeoutMillis: 5_000 });
  try {
    const { rows } = await pool.query<Candidate>(
      "select * from beachhero_private.legacy_publication_batch($1, $2)", [values.after ?? null, limit],
    );
    const counts = { built: 0, skipped: 0, queued: 0, failed: 0 };
    for (const candidate of rows) {
      let reason = candidate.state;
      let status: keyof typeof counts = "skipped";
      if (reason === "queued") {
        if (!values.apply) {
          status = "queued";
        } else {
          reason = await prepareStoredMedia(pool, candidate.owner_id, candidate.media_id, true);
          status = reason === "published" ? "built" : reason === "already_published" ? "skipped" : "failed";
        }
      } else if (reason !== "already_ready") {
        status = "failed";
      }
      counts[status]++;
      console.log(JSON.stringify({ mediaId: candidate.media_id, status, reason }));
    }
    console.log(JSON.stringify({
      mode: values.apply ? "apply" : "dry-run",
      ...counts,
      nextAfter: rows.length === limit ? rows.at(-1)?.media_id : null,
    }));
    return counts.failed ? 1 : 0;
  } finally {
    await pool.end();
    if (values.apply) await betterAuthRuntime().pool.end();
  }
}

try {
  process.exitCode = await run();
} catch {
  console.error("Could not run the legacy media backfill. Check the disposable connection, role, migration and arguments.");
  process.exitCode = 2;
}
