import { parseArgs } from "node:util";
import { Pool } from "pg";
import { closeAppPool } from "../src/lib/db/pool.ts";
import { prepareStoredMedia } from "../src/lib/media/publication-worker.ts";
import { isUuid } from "../src/lib/media/rules.ts";
import { databaseOptions } from "../src/lib/runtime-policy.ts";

// One-off operator tool for rows imported from the old hosted database: builds the sanitized public
// copy of each published photo and clip that has none, from the stored original.
//
//   BEACHHERO_BACKFILL_DB_URL  the bh_legacy_backfill login (a login in role beachhero_legacy_backfill,
//                              created by the operator, with connect on the beachhero database; db/provision-roles.sql
//                              does not create it). Never printed.
//   --apply also needs          BEACHHERO_DB_URL (the application's data login, which writes the public
//                              copy's registry row) and BEACHHERO_MEDIA_ROOT (the media directory).
//   Without --apply the tool only reads: it lists what would be built.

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
    console.log("Usage: node --experimental-strip-types scripts/backfill-public-media.mts [--apply] [--after MEDIA_UUID] [--limit 1-1000]");
    console.log("       node --experimental-strip-types scripts/backfill-public-media.mts --check-coverage");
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

  const database = databaseOptions(process.env.BEACHHERO_BACKFILL_DB_URL ?? "", "bh_legacy_backfill");
  if (values.apply && (!process.env.BEACHHERO_DB_URL || !process.env.BEACHHERO_MEDIA_ROOT?.startsWith("/"))) {
    throw new Error("--apply needs BEACHHERO_DB_URL and an absolute BEACHHERO_MEDIA_ROOT.");
  }
  // A runtime worker leases one connection for its admission lock and uses the
  // other to read and finalize. The operator still processes items serially.
  const pool = new Pool({ ...database, max: 2, connectionTimeoutMillis: 5_000 });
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
    if (values.apply) await closeAppPool();
  }
}

try {
  process.exitCode = await run();
} catch (error) {
  // Only the kind of failure is shown, never its text (it can carry a connection string).
  const kind = error instanceof Error ? `${error.constructor.name}${(error as { code?: string }).code ? ` ${(error as { code?: string }).code}` : ""}` : "unknown";
  console.error(`Could not run the legacy media backfill (${kind}). Check the connection settings, the login role, the migration and the arguments.`);
  process.exitCode = 2;
}
