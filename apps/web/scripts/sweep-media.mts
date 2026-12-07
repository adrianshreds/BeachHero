// Operator only, run from a timer on the server that holds the media root:
//   BEACHHERO_OPERATOR_DB_URL=... BEACHHERO_MEDIA_ROOT=/var/lib/beachhero/media npm run sweep-media
import pg from "pg";
import { createObjectStore } from "../src/lib/storage/object-store.ts";
import { sweepUnregistered } from "./lib/sweep-media.mts";

const url = process.env.BEACHHERO_OPERATOR_DB_URL ?? "";
const root = process.env.BEACHHERO_MEDIA_ROOT ?? "";
if (!url || !root.startsWith("/")) {
  console.error("Usage: npm run sweep-media  (needs BEACHHERO_OPERATOR_DB_URL and BEACHHERO_MEDIA_ROOT)");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  console.log(JSON.stringify({ removed: await sweepUnregistered(createObjectStore(root), pool) }));
} finally {
  await pool.end();
}
