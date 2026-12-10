// Removes media files that no database row accepted (an upload that stopped between the file and its
// row) and stale temp files. Dry run unless --apply. Run hourly by deploy/media/beachhero-media-sweep.timer.
//
//   BEACHHERO_MEDIA_ROOT        media directory (default /var/lib/beachhero/media)
//   BEACHHERO_SWEEP_DB_URL      the bh_sweep login (db/provision-roles.sql; may only call media_object_registered; never printed)
//   --older-than-minutes N      only files older than N minutes (default 60, at least 10)
//   --apply                     delete; without it the script only reports what it would delete
//
// A file is "known" when media_object_registered(id) is true. Quarantined files are judged the same way:
// a hidden item's files keep their registered id, so only a copy left behind by a deleted item goes.
import { Pool } from "pg";
import { assertPrivateRoot, createObjectStore, type ObjectKind } from "../src/lib/storage/object-store.ts";

function option(name: string) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const apply = process.argv.includes("--apply");
const minutes = Number(option("--older-than-minutes") ?? 60);
if (!Number.isFinite(minutes) || minutes < 10) throw new Error("--older-than-minutes must be a number of at least 10");
const rootName = "BEACHHERO_MEDIA_ROOT";
const urlName = "BEACHHERO_SWEEP_DB_URL";
const root = process.env[rootName]?.trim() || "/var/lib/beachhero/media";
const url = process.env[urlName];
if (!url) throw new Error(`${urlName} is not set`);

await assertPrivateRoot(root);
const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 10_000 });
try {
  // Fail on a dead database before judging any file: an unreachable database must never look like "unknown".
  await pool.query("select 1");
  const known = async (_kind: ObjectKind, id: string) => {
    const { rows } = await pool.query<{ found: boolean }>(
      "select beachhero_private.media_object_registered($1::uuid) as found", [id]);
    return rows[0]?.found === true;
  };
  const count = await createObjectStore(root).sweep(known, minutes * 60_000, { dryRun: !apply });
  console.log(`${apply ? "Removed" : "Would remove"} ${count} unreferenced media file(s) older than ${minutes} minutes`);
} finally {
  await pool.end();
}
