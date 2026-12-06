import { parseArgs } from "node:util";
import { Pool } from "pg";
import { betterAuthRuntime } from "../src/lib/better-auth/config.ts";
import { betterAuthDatabaseUrl, fixtureDatabaseUrl } from "../src/lib/loopback-policy.ts";
import { getPublicSupabaseUrl } from "../src/lib/supabase/env.ts";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { isUuid } from "../src/lib/media/rules.ts";

type Candidate = { media_id: string; owner_id: string; state: string };
type CoverageRow = { media_id: string; kind: "photo" | "clip"; state: string };

async function checkCoverage(pool: Pool) {
  const connection = await pool.connect();
  const counts = { published: 0, ready: 0, outstanding: 0, queuedOrUnknown: 0, knownUnavailable: 0 };
  try {
    // Count the whole catalog from one snapshot even if a live publication,
    // account change, or backfill finishes between our read-only pages.
    await connection.query("begin isolation level repeatable read read only");
    let after: string | null = null;
    for (;;) {
      const { rows } = await connection.query<CoverageRow>(
        "select * from beachhero_private.legacy_publication_coverage_page($1)", [after],
      );
      if (!rows.length) break;
      for (const { media_id, kind, state } of rows) {
        counts.published++;
        if (state === "already_ready") {
          counts.ready++;
          continue;
        }
        counts.outstanding++;
        const queued = state === "queued";
        if (queued) counts.queuedOrUnknown++;
        else counts.knownUnavailable++;
        console.log(JSON.stringify({
          mediaId: media_id, kind, status: queued ? "queued_or_unknown" : "known_unavailable",
          reason: queued ? "compatible_original_not_verified" : state,
        }));
      }
      after = rows.at(-1)!.media_id;
    }
    await connection.query("commit");
  } catch (error) {
    await connection.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
  console.log(JSON.stringify({ mode: "coverage", scope: "published_non_deleting_catalog", ...counts }));
  return counts.outstanding ? 1 : 0;
}

async function run() {
  const { values } = parseArgs({ options: {
    apply: { type: "boolean" },
    "check-coverage": { type: "boolean" },
    after: { type: "string" },
    limit: { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("Usage: npm run backfill-public-media -- [--apply] [--after MEDIA_UUID] [--limit 1-1000]");
    console.log("       npm run backfill-public-media -- --check-coverage");
    return 0;
  }
  const coverage = values["check-coverage"];
  if (coverage && (values.apply || values.after !== undefined || values.limit !== undefined)) {
    console.error("--check-coverage scans the entire catalog. Use it by itself.");
    return 2;
  }
  const limit = Number(values.limit ?? "100");
  if ((values.after !== undefined && !isUuid(values.after)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    console.error("Use a media UUID for --after and an integer from 1 to 1000 for --limit.");
    return 2;
  }

  const database = fixtureDatabaseUrl(process.env.BEACHHERO_BACKFILL_DB_URL ?? "");
  if (database.username !== "bh_legacy_backfill" || database.hostname !== "127.0.0.1" || database.port === "54322") {
    throw new Error("Use the separate backfill login on a disposable preview database.");
  }
  if (values.apply) {
    const authDb = betterAuthDatabaseUrl(process.env.BEACHHERO_AUTH_DB_URL ?? "");
    const storage = new URL(getPublicSupabaseUrl());
    if (database.port !== authDb.port || Number(storage.port) + 1 !== Number(database.port)) {
      throw new Error("Use the backfill database and app credentials for the same disposable preview.");
    }
  }
  // A runtime worker leases one connection for its admission lock and uses the
  // other to read and finalize. The operator still processes items serially.
  const pool = new Pool({ connectionString: database.href, max: 2, connectionTimeoutMillis: 5_000 });
  try {
    if (coverage) return await checkCoverage(pool);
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
      const failureClass = status === "failed"
        ? reason === "temporary" ? "transient_or_unknown" : "deterministic"
        : undefined;
      console.log(JSON.stringify({ mediaId: candidate.media_id, status, reason, failureClass }));
    }
    console.log(JSON.stringify({
      mode: values.apply ? "apply" : "dry-run",
      scope: "batch",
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
