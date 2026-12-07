// Deletes published photos and clips whose expiry date has passed (30 days after publication, see
// db/migrations/20261210050000_published_media_expiry.sql): each file, its registry row, then the
// item, in that order, so a failure at any step leaves an item that the next run finishes. Run daily
// by deploy/media/beachhero-media-expiry.timer. Prints media ids, dates and counts only.
//
//   BEACHHERO_MEDIA_EXPIRY    apply | dry-run | off. Unset means dry-run. It deletes only when this is
//                             "apply" AND --apply is given; "off" exits at once; any other value is
//                             refused (exit 1) and nothing is touched.
//   BEACHHERO_MEDIA_ROOT      media directory (default /var/lib/beachhero/media)
//   BEACHHERO_SWEEP_DB_URL    the bh_sweep login (db/provision-roles.sql; never printed)
//   --limit N                 at most N items per run (default 50, at most 500)
//   --max-due N               tripwire: if more than N items are due in the whole library, or at least
//                             10 and more than half of all published and hidden items, delete nothing
//                             and exit 1 (default 100). Raise it by hand after reviewing a dry run.
//   --apply                   delete (also needs BEACHHERO_MEDIA_EXPIRY=apply)
//
// Exit code 1 when the run was refused or any item was not finished; the unit's OnFailure then sends
// the operator alert.
import { Pool } from "pg";
import { assertPrivateRoot, createObjectStore } from "../src/lib/storage/object-store.ts";
import { DEFAULT_LIMIT, DEFAULT_MAX_DUE, expirePublishedMedia, expiryMode } from "./lib/media-expiry.mts";

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const mode = expiryMode(process.env.BEACHHERO_MEDIA_EXPIRY);
if (mode === null) {
  console.error("Media expiry refused: BEACHHERO_MEDIA_EXPIRY must be apply, dry-run or off. Nothing was checked or deleted.");
  process.exit(1);
}
if (mode === "off") {
  console.log("Media expiry disabled (BEACHHERO_MEDIA_EXPIRY=off). Nothing was checked or deleted.");
  process.exit(0);
}

const limit = Number(option("--limit") ?? DEFAULT_LIMIT);
const maxDue = Number(option("--max-due") ?? DEFAULT_MAX_DUE);
if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("--limit must be a whole number from 1 to 500");
if (!Number.isInteger(maxDue) || maxDue < 1) throw new Error("--max-due must be a whole number of at least 1");
const apply = mode === "apply" && process.argv.includes("--apply");
const root = process.env.BEACHHERO_MEDIA_ROOT?.trim() || "/var/lib/beachhero/media";
const url = process.env.BEACHHERO_SWEEP_DB_URL;
if (!url) throw new Error("BEACHHERO_SWEEP_DB_URL is not set");

await assertPrivateRoot(root);
const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000 });
try {
  if (!apply) console.log(`Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=${mode}${mode === "apply" ? ", no --apply" : ""}): nothing will be deleted.`);
  const report = await expirePublishedMedia(pool, createObjectStore(root), {
    limit, maxDue, apply,
    onItem: (item) => console.log(`${apply ? "Expiring" : "Would expire"} ${item.mediaId} published ${item.publishedAt} expired ${item.expiresAt} files ${item.fileKinds.join(",") || "none"}`),
    onFailure: (mediaId, kind) => console.error(`Item ${mediaId} not finished: ${kind}`),
  });
  console.log(`Due ${report.due} of ${report.total} published or hidden item(s); limit ${limit}, max-due ${maxDue}.`);
  if (report.refused === "max_due") {
    console.error(`Refused: ${report.due} due is more than --max-due ${maxDue}. Nothing was deleted. Review a dry run, then re-run by hand with a higher --max-due.`);
    process.exitCode = 1;
  } else if (report.refused === "library_share") {
    console.error(`Refused: ${report.due} due is more than half of all ${report.total} item(s). Nothing was deleted. Check the server clock, then re-run by hand.`);
    process.exitCode = 1;
  } else if (apply) {
    console.log(`Expired ${report.expired} item(s), removed ${report.files} file(s)` +
      `${report.gone ? `, ${report.gone} already deleted by someone else` : ""}` +
      `${report.failed ? `, ${report.failed} not finished (a later run retries)` : ""}` +
      `${report.due > report.listed ? `; ${report.due - report.listed} more due for the next run` : ""}.`);
    if (report.failed) process.exitCode = 1;
  } else {
    console.log(`Would expire ${report.listed} item(s) this run.`);
  }
} finally {
  await pool.end();
}
