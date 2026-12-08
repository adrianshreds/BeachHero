// Deletes published photos and clips whose expiry date has passed (about 30 days after publication, see
// db/migrations/20261210050000_published_media_expiry.sql): each file, its registry row, then the
// item, in that order, so a failure at any step leaves an item that the next run finishes. Run daily
// by deploy/media/beachhero-media-expiry.timer. Prints media ids, dates and counts only.
//
//   BEACHHERO_MEDIA_EXPIRY    apply | dry-run | off, exact text. Unset or empty means dry-run. It deletes only
//                             when this is "apply" AND --apply is given; "off" deletes nothing and lists
//                             nothing; any other value is refused (exit 1) and nothing is touched.
//   BEACHHERO_MEDIA_ROOT      media directory (default /var/lib/beachhero/media)
//   BEACHHERO_SWEEP_DB_URL    the bh_sweep login (db/provision-roles.sql; never printed)
//   BEACHHERO_MEDIA_EXPIRY_MAX_DUE  the unit's tripwire size (digits only, 1 to 999999; anything else is refused)
//   --limit N                 items per batch (default 50, at most 500)
//   --max-items N             items per run in all, over as many batches as needed (default 500, at most 5000)
//   --max-due N               tripwire: if more than N items are due in the whole library, or at least 3 and
//                             more than half of all published and hidden items, delete nothing and exit 1
//                             (default: BEACHHERO_MEDIA_EXPIRY_MAX_DUE from the env file if set, else 10)
//   --accept-due=N            by hand only, never in the unit: the operator states the exact number of items
//                             due now (from a dry run). If it matches, the tripwire is skipped for this run
//                             only, and the run says so loudly; if it does not match, the run is refused.
//   --apply                   delete (also needs BEACHHERO_MEDIA_EXPIRY=apply)
//
// Exit code 1 when the run was refused, any item was not finished, or (in every mode, "off" included) any
// due item is more than 36 hours past its date and still stored; the unit's OnFailure then sends the alert.
import { Pool } from "pg";
import { assertPrivateRoot, createObjectStore } from "../src/lib/storage/object-store.ts";
import {
  DEFAULT_BATCH, DEFAULT_MAX_DUE, DEFAULT_MAX_ITEMS, SHARE_MIN_DUE, expirePublishedMedia, expiryMode, expiryOverview,
} from "./lib/media-expiry.mts";

function option(name: string) {
  const joined = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const mode = expiryMode(process.env.BEACHHERO_MEDIA_EXPIRY);
if (mode === null) {
  console.error("Media expiry refused: BEACHHERO_MEDIA_EXPIRY must be exactly apply, dry-run or off. Nothing was checked or deleted.");
  process.exit(1);
}

const whole = (name: string, fallback: number, min: number, max: number) => {
  const value = Number(option(name) ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return value;
};
const limit = whole("--limit", DEFAULT_BATCH, 1, 500);
const maxItems = whole("--max-items", DEFAULT_MAX_ITEMS, 1, 5000);
const envMaxDue = process.env.BEACHHERO_MEDIA_EXPIRY_MAX_DUE;
if (envMaxDue !== undefined && envMaxDue !== "" && !/^[1-9][0-9]{0,5}$/.test(envMaxDue)) {
  console.error("Media expiry refused: BEACHHERO_MEDIA_EXPIRY_MAX_DUE must be a whole number from 1 to 999999 (digits only). Nothing was checked or deleted.");
  process.exit(1);
}
const maxDue = whole("--max-due", envMaxDue ? Number(envMaxDue) : DEFAULT_MAX_DUE, 1, 1_000_000);
const acceptDue = option("--accept-due") === undefined ? undefined : whole("--accept-due", 0, 1, 1_000_000);
const apply = mode === "apply" && process.argv.includes("--apply");
const root = process.env.BEACHHERO_MEDIA_ROOT?.trim() || "/var/lib/beachhero/media";
const url = process.env.BEACHHERO_SWEEP_DB_URL;
if (mode === "off") console.log("Media expiry disabled (BEACHHERO_MEDIA_EXPIRY=off). Nothing will be deleted; checking for overdue items only.");
if (!url) throw new Error("BEACHHERO_SWEEP_DB_URL is not set");

const overdueMessage = (overdue: number) =>
  `Overdue: ${overdue} item(s) are more than 36 hours past their expiry date and still stored, although the site says they are deleted. ` +
  (apply ? "Check the failures above and the tripwire." : "Set BEACHHERO_MEDIA_EXPIRY=apply (after reviewing a dry run), or delete them by hand.");

const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000 });
try {
  if (mode === "off") {
    const counts = await expiryOverview(pool);
    console.log(`Due ${counts.due} of ${counts.total} published or hidden item(s).`);
    if (counts.overdue > 0) {
      console.error(overdueMessage(counts.overdue));
      process.exitCode = 1;
    }
  } else {
    await assertPrivateRoot(root);
    if (!apply) console.log(`Media expiry dry run (BEACHHERO_MEDIA_EXPIRY=${mode}${mode === "apply" ? ", no --apply" : ""}): nothing will be deleted.`);
    const report = await expirePublishedMedia(pool, createObjectStore(root), {
      batch: limit, maxItems, maxDue, acceptDue, apply,
      onItem: (item) => console.log(`${apply ? "Expiring" : "Would expire"} ${item.mediaId} published ${item.publishedAt} expired ${item.expiresAt} files ${item.fileKinds.join(",") || "none"}`),
      onFailure: (mediaId, kind) => console.error(`Item ${mediaId} not finished: ${kind}`),
    });
    console.log(`Due ${report.due} of ${report.total} published or hidden item(s); batch ${limit}, max-items ${maxItems}, max-due ${maxDue}.`);
    if (report.overridden) {
      console.error(`OPERATOR OVERRIDE: --accept-due=${acceptDue} matches the ${report.due} item(s) due now; the tripwire ` +
        `(${report.overridden === "max_due" ? `more than --max-due ${maxDue}` : "more than half the library"}) is skipped for this run only.`);
    } else if (acceptDue !== undefined && !report.refused) {
      console.error(`OPERATOR OVERRIDE: --accept-due=${acceptDue} given; the tripwire would not have refused this run.`);
    }
    const retry = `Review the list (a dry run prints it), check the server clock, then re-run by hand with --accept-due=${report.due}.`;
    if (report.refused === "max_due") {
      console.error(`Refused: ${report.due} due is more than --max-due ${maxDue}. Nothing was deleted. ${retry}`);
    } else if (report.refused === "library_share") {
      console.error(`Refused: ${report.due} due is more than half of all ${report.total} item(s) (rule applies from ${SHARE_MIN_DUE} due). Nothing was deleted. ${retry}`);
    } else if (report.refused === "accept_mismatch") {
      console.error(`Refused: --accept-due=${acceptDue} does not match the ${report.due} item(s) due now. Nothing was deleted. Run a dry run again and use the count it prints.`);
    } else if (apply) {
      console.log(`Expired ${report.expired} item(s) in ${report.batches} batch(es), removed ${report.files} file(s)` +
        `${report.gone ? `, ${report.gone} already deleted by someone else` : ""}` +
        `${report.failed ? `, ${report.failed} not finished (a later run retries)` : ""}` +
        `${report.due > report.listed ? `; ${report.due - report.listed} more due for the next run` : ""}.`);
    } else {
      console.log(`Would expire ${report.listed} item(s) this run.`);
    }
    if (report.overdue > 0) console.error(overdueMessage(report.overdue));
    if (report.refused || report.failed || report.overdue > 0) process.exitCode = 1;
    // The proof that a dry-run inventory finished (media-expiry-mode.sh apply requires it, from this unit's own journal
    // entries after the last complete reopening). Printed last, only when the whole due list was read; warnings included.
    if (!apply) {
      const invocation = /^[0-9a-f]{32}$/.test(process.env.INVOCATION_ID ?? "") ? process.env.INVOCATION_ID : "none";
      console.log(`Media expiry dry run inventory complete (invocation ${invocation}): due ${report.due} of ${report.total}, ` +
        `would expire ${report.listed}${report.refused ? `, refused (${report.refused})` : ""}` +
        `${report.overdue > 0 ? `, ${report.overdue} overdue` : ""}. Nothing was deleted.`);
    }
  }
} finally {
  await pool.end();
}
