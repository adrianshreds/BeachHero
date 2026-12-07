// Deletes drafts nobody published: the file, its registry row and the draft row, in that order, so a
// failure at any step leaves a draft that the next run finishes. Dry run unless --apply. Run daily by
// deploy/media/beachhero-draft-expiry.timer.
//
//   BEACHHERO_MEDIA_ROOT      media directory (default /var/lib/beachhero/media)
//   BEACHHERO_SWEEP_DB_URL    the bh_sweep login (db/provision-roles.sql; never printed)
//   --older-than-hours N      only drafts created more than N hours ago (default: DRAFT_RETENTION_DAYS, 7 days; at least 1)
//   --limit N                 at most N drafts per run (default 100)
//   --apply                   delete; without it the script only reports what it would delete
import { Pool } from "pg";
import { assertPrivateRoot, createObjectStore } from "../src/lib/storage/object-store.ts";
import { DRAFT_RETENTION_DAYS } from "../src/lib/media/rules.ts";
import { expireStaleDrafts } from "./lib/draft-expiry.mts";

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const hours = Number(option("--older-than-hours") ?? DRAFT_RETENTION_DAYS * 24);
const limit = Number(option("--limit") ?? 100);
if (!Number.isFinite(hours) || hours < 1) throw new Error("--older-than-hours must be a number of at least 1");
if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("--limit must be a whole number from 1 to 500");
const root = process.env.BEACHHERO_MEDIA_ROOT?.trim() || "/var/lib/beachhero/media";
const url = process.env.BEACHHERO_SWEEP_DB_URL;
if (!url) throw new Error("BEACHHERO_SWEEP_DB_URL is not set");

await assertPrivateRoot(root);
const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000 });
try {
  const report = await expireStaleDrafts(pool, createObjectStore(root), { olderThanHours: hours, limit, apply: process.argv.includes("--apply"),
    onFailure: (mediaId, kind) => console.error(`Draft ${mediaId} not finished: ${kind}`) });
  console.log(`${process.argv.includes("--apply") ? "Expired" : "Would expire"} ${report.drafts} draft(s) older than ${hours} hours` +
    (process.argv.includes("--apply") ? `, removed ${report.files} file(s)${report.failed ? `, ${report.failed} not finished (a later run retries)` : ""}` : ""));
  if (report.failed) process.exitCode = 1;
} finally {
  await pool.end();
}
