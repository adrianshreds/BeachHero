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
    result = execute("psql", ["-X", "-A", "-t", "-q", "--no-password", "-v", "ON_ERROR_STOP=1", "--dbname", databaseUrl, "--file", sql], {
      encoding: "utf8", shell: false, timeout: 120000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
      // No URL/SQL/stdout/stderr diagnostics are echoed: they may contain private rows.
    });
  } catch {
    throw new Error("Retirement SQL subprocess could not execute");
  }
  if (!result || result.error || result.signal || result.status !== 0 || result.stderr?.trim()) {
    throw new Error("Retirement SQL subprocess failed; no acceptance recorded");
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
