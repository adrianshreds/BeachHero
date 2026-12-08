// Operator only, on the server that holds the database and the media root. Never shipped.
// On the VPS run it through the runbook wrapper deploy/recovery/runbook/delete-account.sh (maintenance lock and startup gate).
//   BEACHHERO_OPERATOR_DB_URL=postgresql://postgres@%2Fvar%2Frun%2Fpostgresql/beachhero \
//   BEACHHERO_MEDIA_ROOT=/var/lib/beachhero/media npm run delete-account -- <account-uuid>
// The operator login is the database owner reached over the local socket (or loopback); the
// application logins never run this.
import { existsSync } from "node:fs";
import pg from "pg";
import { createObjectStore } from "../src/lib/storage/object-store.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";

// HERO-16: never during a recovery session. Fixed path, no override. The database fence set by the restore proof
// is what enforces it (no connection to the database for any role); this is the early, plain refusal.
const RESTORE_MARKER = "/var/lib/beachhero/RESTORE-IN-PROGRESS";
if (existsSync(RESTORE_MARKER)) {
  console.error(`REFUSED: a restore is in progress (${RESTORE_MARKER}); no account is deleted until restore-guard.sh off`);
  process.exit(1);
}

const url = process.env.BEACHHERO_OPERATOR_DB_URL ?? "";
const root = process.env.BEACHHERO_MEDIA_ROOT ?? "";
const userId = process.argv[2] ?? "";
if (!url || !root.startsWith("/") || !userId) {
  console.error("Usage: npm run delete-account -- <account-uuid>  (needs BEACHHERO_OPERATOR_DB_URL and BEACHHERO_MEDIA_ROOT)");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  console.log(JSON.stringify(await deleteAccountAndMedia(pool, createObjectStore(root), userId)));
} finally {
  await pool.end();
}
