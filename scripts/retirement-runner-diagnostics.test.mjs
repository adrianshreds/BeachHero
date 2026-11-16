// Focused offline tests for the retirement psql adapter's SAFE failure metadata.
// Synthetic transport only: no psql, no DB/Auth/Storage, no network, no credentials.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const runner = () => import("./run-retirement-tap.mjs");
const good = "ok 1 - ordinary denial\nok 2 - preservation\n1..2\n";
const SECRET = "S3CR3T_SENTINEL_x9";
const url = `postgresql://${SECRET}user:${SECRET}pw@${SECRET}.invalid:5432/${SECRET}db`;
const PREFIX = "Retirement SQL subprocess failed; no acceptance recorded";
const KEYS = ["category", "status", "signal", "error", "stderr", "severity", "sqlstate", "line"];
const SAFE_MESSAGE = /^Retirement SQL subprocess (?:failed; no acceptance recorded|could not execute) \[(?:[a-z]+=[A-Za-z0-9_]+ ?)+\]$/;

/** Run the actual adapter with a synthetic transport; returns the thrown error and the sql path it saw. */
function fail(makeResult, databaseUrl = url) {
  return runner().then(({ runRetirementTap }) => {
    let sqlPath;
    let error;
    try {
      runRetirementTap({ databaseUrl, execute(command, args) {
        sqlPath = args.at(-1);
        return makeResult(sqlPath);
      } });
    } catch (caught) { error = caught; }
    assert.ok(error, "no-false-PASS: adapter must throw");
    return { error, sqlPath };
  });
}

function assertPrivate(error, sqlPath) {
  const surfaces = [String(error.message), String(error.stack), JSON.stringify(error.diagnostics ?? null)];
  for (const text of surfaces) {
    assert.ok(!text.includes(SECRET), "secret sentinel leaked");
    assert.ok(!/postgres(?:ql)?:\/\//.test(text), "URL leaked");
    if (sqlPath) assert.ok(!text.includes(sqlPath), "SQL path leaked");
    assert.ok(!text.includes("identity_claims_retirement"), "file name leaked");
  }
  assert.match(error.message, SAFE_MESSAGE);
  assert.deepEqual(Object.keys(error.diagnostics), KEYS);
  assert.ok(Object.isFrozen(error.diagnostics));
}

test("success path unchanged; psql additionally asks for sqlstate-only verbosity", async () => {
  const { runRetirementTap } = await runner();
  let args;
  const result = runRetirementTap({ databaseUrl: url, execute(c, a) { args = a; return { status: 0, signal: null, stdout: good, stderr: "" }; } });
  assert.deepEqual(result, { tests: 2, plan: 2 });
  const i = args.indexOf("VERBOSITY=sqlstate");
  assert.ok(i > 0 && args[i - 1] === "-v", "VERBOSITY=sqlstate must be passed as a psql variable");
  for (const arg of ["-X", "-A", "-t", "-q", "--no-password", "ON_ERROR_STOP=1"]) assert.ok(args.includes(arg));
  assert.ok(!args.includes("--single-transaction"));
  assert.ok(args.at(-1).endsWith("supabase/tests/identity_claims_retirement.sql"));
});

test("missing dependency (undefined function in known file) yields allowlisted SQLSTATE + validated line", async () => {
  const { error, sqlPath } = await fail((p) => ({ status: 3, signal: null, stdout: `${SECRET} row\n`, stderr: `psql:${p}:19: ERROR:  42883\n` }));
  assertPrivate(error, sqlPath);
  assert.ok(error.message.startsWith(PREFIX));
  assert.deepEqual({ ...error.diagnostics }, {
    category: "exit_status", status: 3, signal: "none", error: "none",
    stderr: "sql_error", severity: "ERROR", sqlstate: "42883", line: 19,
  });
});

test("line is only reported for the exact known SQL file; other files keep SQLSTATE only", async () => {
  const { error, sqlPath } = await fail(() => ({ status: 3, stdout: "", stderr: `psql:/tmp/${SECRET}.sql:19: ERROR:  42883\n` }));
  assertPrivate(error, sqlPath);
  assert.equal(error.diagnostics.sqlstate, "42883");
  assert.equal(error.diagnostics.line, "none");
});

for (const [label, stderr, expected] of [
  ["unrecognized SQLSTATE", (p) => `psql:${p}:19: ERROR:  ZZ999\n`, { sqlstate: "unknown", line: 19 }],
  ["malformed SQLSTATE", (p) => `psql:${p}:19: ERROR:  4288\n`, { sqlstate: "unknown", severity: "unknown", line: "none" }],
  ["free-form message instead of code", (p) => `psql:${p}:19: ERROR:  function ${SECRET}() does not exist\n`, { sqlstate: "unknown", severity: "unknown", line: "none" }],
  ["zero line", (p) => `psql:${p}:0: ERROR:  42883\n`, { sqlstate: "unknown", line: "none" }],
  ["oversized line", (p) => `psql:${p}:99999999: ERROR:  42883\n`, { sqlstate: "unknown", line: "none" }],
  ["leading-zero line", (p) => `psql:${p}:019: ERROR:  42883\n`, { sqlstate: "unknown", line: "none" }],
  ["bare sqlstate without location", () => "ERROR:  42P01\n", { sqlstate: "42P01", line: "none", severity: "ERROR" }],
]) {
  test(`stderr parsing rejects/limits ${label}`, async () => {
    const { error, sqlPath } = await fail((p) => ({ status: 3, stdout: "", stderr: stderr(p) }));
    assertPrivate(error, sqlPath);
    for (const [k, v] of Object.entries(expected)) assert.equal(error.diagnostics[k], v, k);
  });
}

test("client/connection fatal: fixed category, no provider text", async () => {
  const stderr = `psql: error: connection to server at "${SECRET}.invalid" (10.0.0.1), port 5432 failed: FATAL:  password authentication failed for user "${SECRET}user"\n`;
  const { error, sqlPath } = await fail(() => ({ status: 2, signal: null, stdout: "", stderr }));
  assertPrivate(error, sqlPath);
  assert.deepEqual({ ...error.diagnostics }, {
    category: "exit_status", status: 2, signal: "none", error: "none",
    stderr: "client_error", severity: "none", sqlstate: "none", line: "none",
  });
});

test("signal termination reports fixed signal enum; unknown signals collapse", async () => {
  let { error, sqlPath } = await fail(() => ({ status: null, signal: "SIGTERM", stdout: good, stderr: "" }));
  assertPrivate(error, sqlPath);
  assert.equal(error.diagnostics.category, "signal");
  assert.equal(error.diagnostics.signal, "SIGTERM");
  assert.equal(error.diagnostics.status, "none");
  ({ error, sqlPath } = await fail(() => ({ status: null, signal: `SIG${SECRET}`, stdout: good, stderr: "" })));
  assertPrivate(error, sqlPath);
  assert.equal(error.diagnostics.signal, "other");
});

test("timeout (ETIMEDOUT + SIGKILL) reports timeout, never error.message", async () => {
  const e = Object.assign(new Error(`spawnSync psql ETIMEDOUT ${SECRET} ${url}`), { code: "ETIMEDOUT", path: `/${SECRET}/psql` });
  const { error, sqlPath } = await fail(() => ({ status: null, signal: "SIGKILL", error: e, stdout: `${SECRET}`, stderr: `${SECRET}` }));
  assertPrivate(error, sqlPath);
  assert.equal(error.diagnostics.category, "timeout");
  assert.equal(error.diagnostics.error, "ETIMEDOUT");
  assert.equal(error.diagnostics.signal, "SIGKILL");
});

for (const [code, category, reported] of [
  ["ENOENT", "spawn_error", "ENOENT"], ["EACCES", "spawn_error", "EACCES"],
  ["ENOBUFS", "output_limit", "ENOBUFS"], [`E${SECRET}`, "spawn_error", "other"], [undefined, "spawn_error", "other"],
]) {
  test(`spawn result error ${reported}/${category}`, async () => {
    const e = Object.assign(new Error(`${SECRET} ${url}`), code ? { code } : {});
    const { error, sqlPath } = await fail(() => ({ status: null, signal: null, error: e, stdout: good, stderr: "" }));
    assertPrivate(error, sqlPath);
    assert.equal(error.diagnostics.category, category);
    assert.equal(error.diagnostics.error, reported);
  });
}

test("thrown transport exception: fixed message + spawn_exception, no exception text", async () => {
  const { runRetirementTap } = await runner();
  let error;
  try {
    runRetirementTap({ databaseUrl: url, execute() { throw new Error(`${SECRET} ${url}`); } });
  } catch (caught) { error = caught; }
  assert.ok(error);
  assert.ok(error.message.startsWith("Retirement SQL subprocess could not execute"));
  assertPrivate(error);
  assert.equal(error.diagnostics.category, "spawn_exception");
});

test("stderr with exit 0 and otherwise-perfect TAP is still rejected (no false PASS)", async () => {
  const { error, sqlPath } = await fail((p) => ({ status: 0, signal: null, stdout: good, stderr: `psql:${p}:40: WARNING:  01000\n${SECRET}\n` }));
  assertPrivate(error, sqlPath);
  assert.equal(error.diagnostics.category, "stderr");
  assert.equal(error.diagnostics.status, 0);
  assert.equal(error.diagnostics.severity, "WARNING");
  assert.equal(error.diagnostics.sqlstate, "01000");
});

test("error severity wins over earlier notices", async () => {
  const { error } = await fail((p) => ({ status: 3, stdout: "", stderr: `psql:${p}:12: NOTICE:  00000\npsql:${p}:19: ERROR:  42883\n` }));
  assert.equal(error.diagnostics.severity, "ERROR");
  assert.equal(error.diagnostics.line, 19);
});

for (const [label, status] of [["huge", 999], ["negative", -1], ["fraction", 3.5], ["string", "3"], ["missing", undefined]]) {
  test(`invalid exit status ${label} collapses to other and still fails`, async () => {
    const { error, sqlPath } = await fail(() => ({ status, signal: null, stdout: good, stderr: "" }));
    assertPrivate(error, sqlPath);
    assert.equal(error.diagnostics.category, "exit_status");
    assert.equal(error.diagnostics.status, "other");
  });
}

test("null/absent transport result fails with fixed category", async () => {
  const { error, sqlPath } = await fail(() => undefined);
  assertPrivate(error, sqlPath);
  assert.equal(error.diagnostics.category, "no_result");
});

test("oversized stderr is not scanned beyond a bound and never echoed", async () => {
  const { error, sqlPath } = await fail((p) => ({ status: 3, stdout: "", stderr: `${SECRET}\n`.repeat(50000) + `psql:${p}:19: ERROR:  42883\n` }));
  assertPrivate(error, sqlPath);
  assert.equal(error.diagnostics.sqlstate, "unknown");
});

test("TAP parser failures after a clean subprocess keep their exact existing messages", async () => {
  const { runRetirementTap } = await runner();
  assert.throws(() => runRetirementTap({ databaseUrl: url, execute: () => ({ status: 0, signal: null, stdout: "not ok 1\n1..1\n", stderr: "" }) }),
    { message: "TAP failed, malformed or out of sequence" });
  assert.throws(() => runRetirementTap({ databaseUrl: url, execute: () => ({ status: 0, signal: null, stdout: "ok 1 # SKIP x\n1..1\n", stderr: "" }) }),
    { message: "TAP bailout/skip/TODO is not acceptance" });
});

test("import is side-effect free even with a target in env (no psql, no output)", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("./run-retirement-tap.mjs", import.meta.url).href)});`], {
    env: { PATH: "/nonexistent", RETIREMENT_DATABASE_URL: url }, encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("CLI prints only the safe metadata line when psql is unavailable", () => {
  const result = spawnSync(process.execPath, [new URL("./run-retirement-tap.mjs", import.meta.url).pathname], {
    env: { PATH: "/nonexistent", RETIREMENT_DATABASE_URL: url }, encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  const line = result.stderr.trim();
  assert.match(line, SAFE_MESSAGE);
  assert.ok(!line.includes(SECRET) && !/ENOENT \/|psql:|postgres/.test(line));
  assert.match(line, /category=spawn_error .*error=ENOENT/);
});
