import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/supabase.yml", import.meta.url), "utf8");
const setupName = "Bootstrap pgTAP in disposable local database";
const registration = "      - name: Offline pgTAP bootstrap regression\n        run: node --test scripts/pgtap-bootstrap.test.mjs\n";
const command = 'psql -X --no-password --host=127.0.0.1 --port=54322 --username=postgres --dbname=postgres -v ON_ERROR_STOP=1 --command="create extension if not exists pgtap with schema extensions;"';

// Deliberately constrain this small step's YAML/shell shape. A comment, echo,
// conditional, ignored failure or alternate target cannot satisfy the contract.
function setupContract(source) {
  const job = source.match(/^  rls:\n([\s\S]*?)(?=^  \S|$(?![\s\S]))/m)?.[1];
  assert.ok(job, "disposable rls job required");
  const header = job.slice(0, job.indexOf("    steps:\n"));
  assert.doesNotMatch(header, /\b(?:if|continue-on-error|environment|container):/);
  assert.match(header, /^    runs-on: ubuntu-latest$/m);
  const steps = job.split(/^      - name: /m).slice(1);
  const setups = steps.filter(step => step.startsWith(`${setupName}\n`));
  assert.equal(setups.length, 1, "one executable pgTAP setup step required");
  const setup = setups[0];
  assert.match(setup, new RegExp(`^${setupName}\\n        env:\\n          PGPASSWORD: postgres\\n        run: >\\n(?:          .+\\n)+\\s*$`));
  const shell = setup.split("        run: >\n")[1].trim().split("\n").map(line => line.trim()).join(" ");
  assert.equal(shell, command, "exact noninteractive, fail-fast loopback setup required; no echo or shell fallback");
  const start = steps.findIndex(step => step === "Start local Supabase\n        run: supabase start\n\n");
  const reset = steps.findIndex(step => step === "Reset database (apply migrations + seed)\n        run: supabase db reset\n\n");
  const bootstrap = steps.indexOf(setup);
  const retirement = steps.findIndex(step => step.startsWith("Identity retirement SQL (strict semantic TAP)\n"));
  assert.ok(start >= 0 && reset > start && bootstrap === reset + 1 && retirement > bootstrap,
    "bootstrap must immediately follow local reset, before retirement and other SQL consumers");
  return shell;
}

test("workflow bootstraps pgTAP after disposable reset and before first consumer", () => {
  setupContract(workflow);
});

test("bootstrap regression is executable in existing offline validate job", () => {
  const validate = workflow.split("  validate:\n")[1]?.split("  rls:\n")[0];
  assert.ok(validate?.includes(registration), "offline bootstrap test registration required");
});

test("exact setup shell passes safe argv and propagates psql failure without secret echo (stub only)", () => {
  const shell = setupContract(workflow);
  // Never invoke a psql binary. The strict source contract above must pass first;
  // this shell function records arguments only, with a synthetic sentinel env.
  for (const status of [0, 37]) {
    const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-e", "-c",
      'psql() { printf "%s\\0" "$@"; return "$BOOTSTRAP_TEST_STATUS"; }\n' + shell], {
      env: { PATH: "/nonexistent", PGPASSWORD: "synthetic-do-not-echo", BOOTSTRAP_TEST_STATUS: String(status) },
      encoding: "utf8", timeout: 3000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.equal(result.status, status);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.split("\0"), ["-X", "--no-password", "--host=127.0.0.1", "--port=54322", "--username=postgres", "--dbname=postgres", "-v", "ON_ERROR_STOP=1", "--command=create extension if not exists pgtap with schema extensions;", ""]);
    assert.ok(!result.stdout.includes("synthetic-do-not-echo"));
  }
});

test("setup contract rejects disabled, late, unsafe or merely commented setup", () => {
  setupContract(workflow);
  const mutations = [
    source => source.replace(`      - name: ${setupName}\n`, `      - name: ${setupName}\n        if: false\n`),
    source => source.replace(`      - name: ${setupName}\n`, `      - name: ${setupName}\n        continue-on-error: true\n`),
    source => source.replace("  rls:\n", "  rls:\n    if: false\n"),
    source => source.replace("--host=127.0.0.1", "--host=remote.invalid"),
    source => source.replace("--port=54322", "--port=5432"),
    source => source.replace("--no-password", ""),
    source => source.replace("psql -X", "psql"),
    source => source.replace("ON_ERROR_STOP=1", "ON_ERROR_STOP=0"),
    source => source.replace("          psql -X", "          true # psql -X"),
    source => source.replace("          psql -X", "          echo psql -X"),
    source => source.replace('extensions;"', 'extensions;" || true'),
    source => source.replace('extensions;"', 'extensions;"; echo "$PGPASSWORD"'),
    source => {
      const setup = source.match(new RegExp(`      - name: ${setupName}\\n[\\s\\S]*?(?=      - name:)`))[0];
      return source.replace(setup, "").replace("      - name: Moderation reports RLS", setup + "      - name: Moderation reports RLS");
    },
  ];
  for (const mutate of mutations) assert.throws(() => setupContract(mutate(workflow)));
});
