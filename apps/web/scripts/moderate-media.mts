// HERO-33 operator tool: lists published captures for an automated review, hides one (never deletes),
// and unhides one. Operator only, on the machine that holds the database and the media root; the
// application never runs it. Settings come from the environment only, never from arguments:
//   BEACHHERO_OPERATOR_DB_URL  the database owner over the local socket or loopback (never printed)
//   BEACHHERO_MEDIA_ROOT       media directory
//   BEACHHERO_DEPLOYMENT       a name for the output's "environment" field (for example local)
// `node --env-file=<file>` works:
//   npm run -s moderate-media -- list-published [--limit 200] [--after <cursor>] [--json]
//   npm run -s moderate-media -- hide --id <uuid> [--reason "..."] [--override-unhide] [--json]
//   npm run -s moderate-media -- unhide --id <uuid> [--reason "..."] [--json]
// With --json, stdout is exactly one JSON object. Exit 0 when ok, 1 on a refusal or failure, 2 on bad usage.
// Refused while a restore is in progress, and for a database that is not on this machine.
import pg from "pg";
import { assertPrivateRoot, createObjectStore } from "../src/lib/storage/object-store.ts";
import { USAGE, environmentName, parseArgs, preflight, render, run, wantsJson, type Output } from "./lib/moderate-media.mts";

const argv = process.argv.slice(2);
const json = wantsJson(argv);

function finish(output: Output, asJson = json): never {
  if (output.body.code === "usage" && !asJson) console.error(USAGE);
  console.log(render(output.body, asJson));
  process.exit(output.exit);
}

const ready = preflight(process.env);
if ("exit" in ready) finish(ready);
const command = parseArgs(argv);
if ("usage" in command) finish({ exit: 2, body: { ok: false, code: "usage", detail: command.usage } });
try {
  await assertPrivateRoot(ready.root);
} catch {
  finish({ exit: 1, body: { ok: false, code: "failed", detail: "media_root_not_private" } }, command.json);
}

const pool = new pg.Pool({ connectionString: ready.url, max: 1 });
// A connection error is reported by code only: its message can name the host.
pool.on("error", () => undefined);
let output: Output;
try {
  output = await run(command, pool, createObjectStore(ready.root), ready.root, environmentName(process.env));
} finally {
  await pool.end().catch(() => undefined);
}
finish(output, command.json);
