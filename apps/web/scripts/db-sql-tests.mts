// Runs the SQL policy tests in db/tests against a disposable plain PostgreSQL.
// Usage: node --experimental-strip-types scripts/db-sql-tests.mts [file ...]
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startPostgres } from "./lib/pg-fixture.mts";

const directory = fileURLToPath(new URL("../../../db/tests/", import.meta.url));
const requested = process.argv.slice(2);
// scaled_back_mvp.sql includes every other suite in one psql session.
const files = requested.length ? requested : ["scaled_back_mvp.sql"];
const database = await startPostgres();
let failed = 0;
try {
  const url = new URL(database.adminUrl);
  for (const file of files) {
    // Each file rolls back, so one database serves all of them.
    const result = spawnSync("psql", ["--no-psqlrc", "--no-password", "--set=ON_ERROR_STOP=1", "--quiet", "--file", `${directory}${file}`], {
      encoding: "utf8", env: { PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port, PGDATABASE: url.pathname.slice(1),
        PGUSER: "postgres", PGPASSWORD: decodeURIComponent(url.password) },
    });
    const ok = result.status === 0;
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"} ${file}`);
    for (const line of result.stdout.split("\n")) if (/all checks passed/.test(line)) console.log(`  ${line.trim()}`);
    if (!ok) console.log(`${result.stderr.trim().split("\n").slice(0, 6).join("\n")}`);
  }
} finally {
  database.stop();
}
if (failed) process.exitCode = 1;
