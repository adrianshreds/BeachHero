import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const runner = () => import("./run-retirement-tap.mjs");
const good = "ok 1 - ordinary denial\nok 2 - preservation\n1..2\n";
// Execute the ACTUAL side-effect-free validator with only its file-read boundary
// altered. Never edit source/registrations merely to test a missing registration.
function validateMutation(mutate) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const filename = new URL("./validate-supabase.mjs", import.meta.url);
  const source = readFileSync(filename, "utf8")
    .replace(/^#!.*\n/, "")
    .replace(/^import .*;\n/gm, "")
    .replace('const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");', `const root = ${JSON.stringify(root)};`);
  const messages = [];
  const state = { exitCode: undefined, exit(code) { this.exitCode = code; throw new Error("validator-stop"); } };
  try {
    vm.runInNewContext(source, {
      path, existsSync, readdirSync, process: state,
      readFileSync(file, encoding) { return mutate(String(file), readFileSync(file, encoding)); },
      console: { log() {}, error(text) { messages.push(text); } },
    }, { filename: "actual-validator-mutation", timeout: 5000 });
  } catch (error) {
    if (error.message !== "validator-stop") throw error;
  }
  return { code: state.exitCode, messages };
}
for (const gate of ["node scripts/run-retirement-tap.mjs", "node --test scripts/retirement-ci.test.mjs", "npm run test:invite-http"]) {
  test(`actual validator rejects true-comment witness ${gate}`, () => {
    const result = validateMutation((file, text) => file.endsWith(".github/workflows/supabase.yml") ? text.replace(gate, `true # ${gate}`) : text);
    assert.equal(result.code, 1);
  });
}
test("actual validator accepts unchanged executable registrations", () => {
  assert.equal(validateMutation((file, text) => text).code, undefined);
});
for (const name of ["Identity retirement SQL (strict semantic TAP)", "Offline retirement TAP and registration tests", "Invite HTTP journey (HERO-24)"]) {
  test(`actual validator rejects disabled step ${name}`, () => {
    const result = validateMutation((file, text) => file.endsWith(".github/workflows/supabase.yml") ? text.replace(`      - name: ${name}\n`, `      - name: ${name}\n        if: false\n`) : text);
    assert.equal(result.code, 1);
  });
}
test("actual validator rejects disabled runtime job", () => {
  const result = validateMutation((file, text) => file.endsWith(".github/workflows/supabase.yml") ? text.replace("  rls:\n", "  rls:\n    if: false\n") : text);
  assert.equal(result.code, 1);
});
for (const mode of ["success", "test-failure", "term-resistant", "hung-readiness", "early-exit", "acquisition-term", "acquisition-int", "acquisition-repeat", "cleanup-signal", "cleanup-failure", "invite-hung", "invite-term", "invite-int", "invite-repeat", "invite-acquisition-term", "invite-acquisition-int", "invite-success", "invite-failure", "invite-failure-cleanup"]) {
  test(`exact workflow shell with harmless children: ${mode}`, () => {
    const result = spawnSync("python3", [fileURLToPath(new URL("./claims-ci-shell-regression.py", import.meta.url)), mode], {
      encoding: "utf8", timeout: 8000, killSignal: "SIGKILL",
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const evidence = JSON.parse(result.stdout);
    console.log(`OS_READBACK ${JSON.stringify(evidence)}`);
  });
}
const invalid = {
  "not-ok": "not ok 1 - denied\n1..1\n",
  bailout: "Bail out! aborted\n",
  skip: "ok 1 - denied # SKIP unavailable\n1..1\n",
  todo: "ok 1 - denied # TODO later\n1..1\n",
  "not-ok-todo": "not ok 1 # TODO later\n1..1\n",
  "duplicate assertion": "ok 1\nok 1\n1..2\n",
  "missing plan": "ok 1\n",
  "mismatched plan": "ok 1\n1..2\n",
  "zero plan": "1..0\n",
  "skipped zero plan": "1..0 # SKIP missing\n",
  "duplicate plan": "1..1\nok 1\n1..1\n",
  "missing assertion": "1..1\n",
  "missing number": "ok - denied\n1..1\n",
  "out of order": "ok 2\n1..1\n",
  "after final plan": "ok 1\n1..2\nok 2\n",
  "SQL noise": "ERROR: failed\nok 1\n1..1\n",
  "nested TAP": "    ok 1\n1..1\n",
  empty: "",
};
for (const [label, text] of Object.entries(invalid)) {
  test(`TAP rejects ${label}`, async () => {
    const { parseRetirementTap } = await runner();
    assert.throws(() => parseRetirementTap(text));
  });
}
test("TAP accepts complete trailing plan and diagnostics", async () => {
  const { parseRetirementTap } = await runner();
  assert.deepEqual(parseRetirementTap(`# diagnostics\n${good}`), { tests: 2, plan: 2 });
});
test("TAP accepts leading plan and optional version with CRLF", async () => {
  const { parseRetirementTap } = await runner();
  assert.deepEqual(parseRetirementTap("TAP version 13\r\n1..2\r\nok 1\r\nok 2 - safe\r\n"), { tests: 2, plan: 2 });
});
test("runner requires explicit target before invoking subprocess", async () => {
  const { runRetirementTap } = await runner();
  let calls = 0;
  for (const databaseUrl of [undefined, "", " ", "not-a-uri"]) {
    assert.throws(() => runRetirementTap({ databaseUrl, execute() { calls++; } }));
  }
  assert.equal(calls, 0);
});
test("runner psql argv ignores rc, forbids password prompting, stops SQL errors; no nested transaction", async () => {
  const { runRetirementTap } = await runner();
  let observed;
  const result = runRetirementTap({ databaseUrl: "postgresql://synthetic.invalid/fixture", execute(command, args, options) {
    observed = { command, args, options };
    return { status: 0, signal: null, stdout: good, stderr: "" };
  } });
  assert.deepEqual(result, { tests: 2, plan: 2 });
  assert.equal(observed.command, "psql");
  for (const arg of ["-X", "-A", "-t", "-q", "--no-password", "ON_ERROR_STOP=1"]) assert.ok(observed.args.includes(arg));
  assert.ok(observed.args.at(-1).endsWith("supabase/tests/identity_claims_retirement.sql"));
  assert.ok(!observed.args.includes("--single-transaction"));
  assert.equal(observed.options.shell, false);
  assert.equal(observed.options.killSignal, "SIGKILL");
  assert.ok(observed.options.timeout > 0 && observed.options.maxBuffer > 0);
});
for (const [label, failure] of Object.entries({
  exit: { status: 3 }, signal: { status: null, signal: "SIGTERM" },
  spawn: { error: new Error("synthetic failure") },
  stderr: { stderr: "ERROR: synthetic" },
  "semantic failure with exit0": { stdout: invalid["not-ok"] },
  "missing stdout": { stdout: undefined },
})) {
  test(`runner rejects subprocess ${label}`, async () => {
    const { runRetirementTap } = await runner();
    assert.throws(() => runRetirementTap({ databaseUrl: "postgresql://synthetic.invalid/fixture", execute() {
      return { status: 0, signal: null, stdout: good, stderr: "", ...failure };
    } }));
  });
}
test("runner sanitizes thrown subprocess errors", async () => {
  const { runRetirementTap } = await runner();
  assert.throws(() => runRetirementTap({ databaseUrl: "postgresql://synthetic.invalid/fixture", execute() {
    throw new Error("private synthetic diagnostic");
  } }), (error) => !String(error).includes("private synthetic"));
});
test("CLI with absent target fails closed without psql or connection", async () => {
  const result = spawnSync(process.execPath, [new URL("./run-retirement-tap.mjs", import.meta.url).pathname], {
    env: { PATH: "/nonexistent" }, encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /explicit|RETIREMENT_DATABASE_URL/);
  assert.doesNotMatch(result.stderr, /ENOENT|psql:/);
});
test("four retired aliases removed; existing offline retirement smoke retained", () => {
  const pkg = JSON.parse(readFileSync(new URL("../apps/web/package.json", import.meta.url), "utf8"));
  for (const alias of ["test:beachhero-rankings", "test:identity-claims", "test:identity-claims-http", "test:identity-claims-browser"]) assert.ok(!(alias in pkg.scripts));
  assert.match(pkg.scripts.smoke, /claims-retirement\.test\.mts/);
  assert.match(pkg.scripts.smoke, /claims-navigation-retirement\.test\.mts/);
});
test("workflow unregisters legacy success while wiring strict retirement and surviving gates", () => {
  const wf = readFileSync(new URL("../.github/workflows/supabase.yml", import.meta.url), "utf8");
  assert.ok(!/identity_claims\.sql|beachhero_rankings\.sql|test:identity-claims|test:beachhero-rankings|CLAIMS_HTTP_BASE_URL/.test(wf), "legacy registrations remain (source omitted)");
  assert.ok(/node scripts\/run-retirement-tap\.mjs/.test(wf), "semantic runner registration missing");
  assert.ok(/RETIREMENT_DATABASE_URL:/.test(wf), "explicit CI target missing");
  assert.ok(/node --test scripts\/retirement-ci\.test\.mjs/.test(wf), "offline CI suite missing");
  for (const gate of ["test:invite-http", "test:surfhero-rankings", "test:media-galleries", "test:footage-matching", "test:moderation-reports", "test:surf-session-selects", "rls_security_negatives.sql", "rls_footage_matching.sql"]) assert.ok(wf.includes(gate), gate);
  assert.ok(/for owned in \(test_child, server\):/.test(wf), "both exact child cleanup paths missing");
  assert.ok(/owned\.wait\(timeout=term_grace\)/.test(wf), "bounded TERM reap missing");
  assert.ok(/owned\.kill\(\)/.test(wf), "owned KILL escalation missing");
  assert.ok(/owned\.wait\(timeout=kill_grace\)/.test(wf), "bounded KILL reap missing");
  assert.ok(/invite_budget = 120\.0/.test(wf), "finite invite deadline missing");
  assert.ok(/test_child\.wait\(timeout=min\(0\.1, remaining\)\)/.test(wf), "cancellable invite wait missing");
});
test("offline validator matches replacement workflow and alias contract", () => {
  const result = spawnSync(process.execPath, [new URL("./validate-supabase.mjs", import.meta.url).pathname], { encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const source = readFileSync(new URL("./validate-supabase.mjs", import.meta.url), "utf8");
  assert.ok(/run-retirement-tap\.mjs/.test(source), "runner registration required");
  assert.ok(/identity_claims_retirement\.sql/.test(source), "SQL registration required");
  assert.ok(/retiredAliases/.test(source), "alias denial required");
});
for (const alias of ["test:beachhero-rankings", "test:identity-claims", "test:identity-claims-http", "test:identity-claims-browser"]) {
  test(`actual validator rejects reintroduced alias ${alias}`, () => {
    const result = validateMutation((file, text) => {
      if (!file.endsWith("apps/web/package.json")) return text;
      const pkg = JSON.parse(text);
      pkg.scripts[alias] = "node retired-success.mjs";
      return JSON.stringify(pkg);
    });
    assert.equal(result.code, 1);
    assert.ok(result.messages.some((line) => line.includes(`retired success alias still registered: ${alias}`)));
  });
}
for (const gate of ["node scripts/run-retirement-tap.mjs", "rls_footage_matching.sql", "test:media-galleries"]) {
  test(`actual validator rejects missing surviving/retirement gate ${gate}`, () => {
    const result = validateMutation((file, text) => file.endsWith(".github/workflows/supabase.yml") ? text.replace(gate, "missing-registration") : text);
    assert.equal(result.code, 1);
    assert.ok(result.messages.some((line) => line.includes(`missing executable RLS step marker: ${gate}`)));
  });
}
