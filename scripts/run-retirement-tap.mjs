#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

/** Strict flat pgTAP subset: never accept skipped, partial or TODO acceptance. */
export function parseRetirementTap(output) {
  if (typeof output !== "string") throw new Error("Missing TAP output");
  let tests = 0;
  let plan;
  let finalPlan = false;
  let version = false;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim() || line.startsWith("#")) continue;
    if (/^Bail out!/i.test(line) || /#\s*(?:SKIP|TODO)\b/i.test(line)) {
      throw new Error("TAP bailout/skip/TODO is not acceptance");
    }
    if (line === "TAP version 13" && !version && tests === 0 && plan === undefined) {
      version = true;
      continue;
    }
    const planned = /^1\.\.([0-9]+)$/.exec(line);
    if (planned) {
      const count = Number(planned[1]);
      if (plan !== undefined || !Number.isSafeInteger(count) || count < 1) throw new Error("Invalid TAP plan");
      plan = count;
      finalPlan = tests > 0;
      continue;
    }
    const assertion = /^(ok|not ok) ([1-9][0-9]*)(?:\s+-\s+.*)?$/.exec(line);
    if (!assertion || finalPlan || assertion[1] !== "ok" || Number(assertion[2]) !== tests + 1) {
      throw new Error("TAP failed, malformed or out of sequence");
    }
    tests++;
  }
  if (plan === undefined || tests === 0 || tests !== plan) throw new Error("Missing/mismatched TAP plan");
  return { tests, plan };
}

// Safe failure metadata: ONLY fixed enums, small validated integers and allowlisted
// SQLSTATEs are ever reported. Never stdout/stderr bodies, URL, credentials, paths,
// rows, exception.message or other provider text.
const SIGNALS = new Set(["SIGKILL", "SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT", "SIGABRT", "SIGSEGV", "SIGPIPE", "SIGBUS"]);
const SPAWN_ERRORS = new Set(["ENOENT", "EACCES", "EPERM", "ETIMEDOUT", "ENOBUFS", "E2BIG", "ENOMEM", "EAGAIN"]);
const SEVERITIES = ["ERROR", "FATAL", "PANIC", "WARNING", "NOTICE"];
/** Recognized PostgreSQL SQLSTATEs (fixed allowlist); anything else is "unknown". */
const SQLSTATES = new Set([
  "00000", "01000", "0A000", "08001", "08006", "22023", "22P02", "23502", "23503", "23505", "23514",
  "25001", "25P02", "28000", "28P01", "38000", "3D000", "3F000", "40001", "40P01", "42501", "42601",
  "42703", "42704", "42723", "42725", "42804", "42809", "42883", "42P01", "42P07", "53300", "55P03",
  "57014", "57P01", "58P01", "P0001", "P0002", "P0004", "XX000",
]);
const MAX_STDERR_SCAN = 64 * 1024;
const MAX_SQL_LINE = 9999;

function safeStatus(status) {
  if (status === null || status === undefined) return status === null ? "none" : "other";
  return Number.isInteger(status) && status >= 0 && status <= 255 ? status : "other";
}

/** Classify psql stderr into fixed fields. Expects psql `-v VERBOSITY=sqlstate` output. */
function classifyStderr(stderr, sqlPath) {
  const none = { stderr: "empty", severity: "none", sqlstate: "none", line: "none" };
  if (typeof stderr !== "string" || !stderr.trim()) return none;
  if (stderr.length > MAX_STDERR_SCAN) return { stderr: "unrecognized", severity: "none", sqlstate: "unknown", line: "none" };
  let first;
  let firstError;
  let client = false;
  for (const raw of stderr.split(/\r?\n/)) {
    if (raw.startsWith("psql: error:") || raw.startsWith("psql: fatal:")) { client = true; continue; }
    // [psql:<file>:<line>: ]<SEVERITY>:  <CODE>   (no other text accepted)
    const m = /^(?:psql:(.+):([0-9]+): )?([A-Z]+):  ([0-9A-Z]{5})$/.exec(raw);
    if (!m || !SEVERITIES.includes(m[3])) continue;
    const lineOk = m[1] === sqlPath && /^[1-9][0-9]{0,3}$/.test(m[2]) && Number(m[2]) <= MAX_SQL_LINE;
    const hit = {
      severity: m[3],
      // A located code with an invalid line is treated as untrusted as a whole.
      sqlstate: (m[1] === undefined || m[1] !== sqlPath || lineOk) && SQLSTATES.has(m[4]) ? m[4] : "unknown",
      line: lineOk ? Number(m[2]) : "none",
    };
    first ??= hit;
    if (!firstError && ["ERROR", "FATAL", "PANIC"].includes(hit.severity)) firstError = hit;
  }
  const chosen = firstError ?? first;
  if (chosen) return { stderr: "sql_error", ...chosen };
  if (client) return { stderr: "client_error", severity: "none", sqlstate: "none", line: "none" };
  return { stderr: "unrecognized", severity: "unknown", sqlstate: "unknown", line: "none" };
}

/** Fixed-shape, frozen metadata for a failed/odd subprocess result. Never contains provider text. */
export function classifyRetirementFailure(result, sqlPath) {
  if (!result || typeof result !== "object") {
    return Object.freeze({ category: "no_result", status: "none", signal: "none", error: "none", stderr: "empty", severity: "none", sqlstate: "none", line: "none" });
  }
  const code = result.error && typeof result.error.code === "string" ? result.error.code : undefined;
  const error = result.error ? (SPAWN_ERRORS.has(code) ? code : "other") : "none";
  const signal = result.signal ? (SIGNALS.has(result.signal) ? result.signal : "other") : "none";
  const status = safeStatus(result.status);
  const category = result.error
    ? (code === "ETIMEDOUT" ? "timeout" : code === "ENOBUFS" ? "output_limit" : "spawn_error")
    : result.signal ? "signal" : result.status !== 0 ? "exit_status" : "stderr";
  return Object.freeze({ category, status, signal, error, ...classifyStderr(result.stderr, sqlPath) });
}

function failure(prefix, diagnostics) {
  const fields = Object.entries(diagnostics).map(([k, v]) => `${k}=${v}`).join(" ");
  const error = new Error(`${prefix} [${fields}]`);
  error.diagnostics = diagnostics;
  return error;
}

/** Import-safe adapter. Tests inject transport; only explicit CLI invocation runs psql. */
export function runRetirementTap({ databaseUrl, execute = spawnSync }) {
  let target;
  try { target = new URL(databaseUrl); } catch { /* fixed safe error below */ }
  if (!target || !["postgres:", "postgresql:"].includes(target.protocol) || !target.hostname || target.pathname.length < 2) {
    throw new Error("Explicit RETIREMENT_DATABASE_URL required");
  }
  const sql = fileURLToPath(new URL("../supabase/tests/identity_claims_retirement.sql", import.meta.url));
  let result;
  try {
    result = execute("psql", ["-X", "-A", "-t", "-q", "--no-password", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate", "--dbname", databaseUrl, "--file", sql], {
      encoding: "utf8", shell: false, timeout: 120000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
      // Only fixed-enum metadata is echoed (see classifyRetirementFailure); bodies may contain private rows.
    });
  } catch {
    throw failure("Retirement SQL subprocess could not execute", Object.freeze({
      category: "spawn_exception", status: "none", signal: "none", error: "other", stderr: "empty", severity: "none", sqlstate: "none", line: "none",
    }));
  }
  if (!result || result.error || result.signal || result.status !== 0 || result.stderr?.trim()) {
    throw failure("Retirement SQL subprocess failed; no acceptance recorded", classifyRetirementFailure(result, sql));
  }
  return parseRetirementTap(result.stdout);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = runRetirementTap({ databaseUrl: process.env.RETIREMENT_DATABASE_URL });
    console.log(`Retirement SQL TAP passed: ${result.tests}/${result.plan}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
