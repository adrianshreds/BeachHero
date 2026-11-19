// Deterministic, offline CI path-filter / test-registration coverage check.
// Reads workflow YAML and package scripts as text only (no network, no DB, no
// dependency install). Each rule ties a test's actual file inputs to the
// workflow path filter that must trigger the job running that test.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const web = () => read(".github/workflows/web.yml");
const supabase = () => read(".github/workflows/supabase.yml");
const prGate = () => read(".github/workflows/pr-gate.yml");
const pkg = () => JSON.parse(read("apps/web/package.json"));

/** Extract `on.<event>.paths` entries from a workflow (line-based, 2/4/6 indent). */
export function triggerPaths(yml, event) {
  const lines = yml.split("\n");
  const start = lines.findIndex((l) => l === `  ${event}:`);
  if (start < 0) return null;
  const out = [];
  let inPaths = false;
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,2}\S/.test(line)) break; // next event or top-level key
    if (line === "    paths:") { inPaths = true; continue; }
    if (/^ {4}\S/.test(line)) { inPaths = false; continue; }
    const m = inPaths && line.match(/^ {6}- "([^"]+)"$/);
    if (m) out.push(m[1]);
  }
  return out;
}

/** GitHub-style glob: `**` spans directories, `*` stays inside one segment. */
export function globMatch(pattern, file) {
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${re}$`).test(file);
}
const covered = (patterns, file) => patterns.some((p) => globMatch(p, file));

const scriptFiles = (command) => command.split(/\s+/).filter((t) => /^scripts\/.+\.(mts|mjs|ts)$/.test(t));

/** Repo-relative files outside apps/web that an apps/web test reads. */
function webTestExternalInputs(rel) {
  const text = read(path.join("apps/web", rel));
  const found = new Set();
  for (const m of text.matchAll(/(?:\.\.\/)+((?:supabase|docs|scripts|\.github)\/[A-Za-z0-9_.\/-]*)/g)) found.add(m[1]);
  for (const m of text.matchAll(/new URL\(\s*['"]((?:supabase|docs|scripts|\.github)\/[^'"]*)['"]\s*,\s*root\s*\)/g)) found.add(m[1]);
  return [...found].map((f) => (f.endsWith("/") ? `${f}example.sql` : f));
}

/** Repo-relative files a root scripts/*.mjs test reads via import.meta.url. */
function rootTestInputs(rel) {
  const text = read(rel);
  const found = new Set([rel]);
  for (const m of text.matchAll(/new URL\(\s*['"](\.\.?\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g)) {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
    found.add(resolved.endsWith("/") ? `${resolved}example.sql` : resolved);
  }
  return [...found];
}

/** apps/web script plus transitive relative imports, repo-relative. */
function importClosure(rel, seen = new Set()) {
  if (seen.has(rel) || !existsSync(path.join(root, rel))) return seen;
  seen.add(rel);
  for (const m of read(rel).matchAll(/from\s+["'](\.\.?\/[^"']+)["']/g)) {
    importClosure(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])), seen);
  }
  return seen;
}

function jobBlock(yml, job) {
  const lines = yml.split("\n");
  const start = lines.findIndex((l) => l === `  ${job}:`);
  assert.ok(start >= 0, `job ${job} missing`);
  const end = lines.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

test("path filters are well-formed and push/pull_request filters are identical", () => {
  for (const [name, yml] of [["web", web()], ["supabase", supabase()]]) {
    const push = triggerPaths(yml, "push");
    const pr = triggerPaths(yml, "pull_request");
    assert.ok(push?.length && pr?.length, `${name}: path filters not parsed`);
    assert.deepEqual(push, pr, `${name}: push and pull_request path filters differ`);
    for (const p of push) if (!p.includes("*")) assert.ok(existsSync(path.join(root, p)), `${name}: stale literal path filter ${p}`);
  }
});

test("PR Gate stays unfiltered and still runs lint, typecheck, smoke, build and offline validator", () => {
  const yml = prGate();
  assert.equal(triggerPaths(yml, "pull_request")?.length ?? 0, 0, "PR Gate must not be path-filtered");
  for (const step of ["npm run lint", "npm run typecheck", "npm run smoke", "npm run build", "node scripts/validate-supabase.mjs"]) {
    assert.ok(yml.includes(`run: ${step}`), `PR Gate lost ${step}`);
  }
  assert.match(yml, /^permissions:\n {2}contents: read$/m, "PR Gate permissions changed");
});

test("Web workflow triggers for web source/tests and for every outside input its smoke suite reads", () => {
  const paths = triggerPaths(web(), "pull_request");
  for (const probe of ["apps/web/src/app/page.tsx", "apps/web/scripts/smoke.mts", "apps/web/scripts/lib/supabase-test.ts", "apps/web/package.json", ".github/workflows/web.yml"]) {
    assert.ok(covered(paths, probe), `web.yml does not trigger for ${probe}`);
  }
  const missing = [];
  for (const rel of scriptFiles(pkg().scripts.smoke)) {
    for (const input of webTestExternalInputs(rel)) if (!covered(paths, input)) missing.push(`${rel} -> ${input}`);
  }
  assert.deepEqual(missing, [], "web.yml path filter misses inputs read by smoke-registered tests");
});

test("every offline apps/web test is registered in smoke; mvp-integration is a pure subset (no double counting)", () => {
  const scripts = pkg().scripts;
  const smoke = new Set(scriptFiles(scripts.smoke));
  const offline = readdirSync(path.join(root, "apps/web/scripts"))
    .filter((f) => /\.test\.(mts|mjs)$/.test(f) || f === "smoke.mts")
    .map((f) => `scripts/${f}`);
  assert.deepEqual(offline.filter((f) => !smoke.has(f)), [], "offline web test not registered in smoke");
  assert.deepEqual(scriptFiles(scripts["test:mvp-integration"]).filter((f) => !smoke.has(f)), [], "mvp-integration file outside smoke");
  for (const f of smoke) assert.ok(existsSync(path.join(root, "apps/web", f)), `smoke registers missing ${f}`);
});

test("every root scripts/*.test.mjs runs in the Supabase offline job and its inputs trigger that workflow", () => {
  const yml = supabase();
  const validate = jobBlock(yml, "validate");
  const paths = triggerPaths(yml, "pull_request");
  const tests = readdirSync(path.join(root, "scripts")).filter((f) => /\.test\.mjs$/.test(f)).map((f) => `scripts/${f}`);
  // Only the explicit vm-modules flag (vm.SourceTextModule loaders), optionally
  // with strip-types for loaders that evaluate .ts sources, is accepted.
  const registered = (t) => [`run: node --test ${t}`, `run: node --experimental-vm-modules --test ${t}`,
    `run: node --experimental-vm-modules --experimental-strip-types --test ${t}`]
    .some((line) => validate.split("\n").some((l) => l.trim() === line));
  assert.deepEqual(tests.filter((t) => !registered(t)), [], "root offline test not executed by Supabase validate job");
  const missing = [];
  for (const t of tests) for (const input of rootTestInputs(t)) if (!covered(paths, input)) missing.push(`${t} -> ${input}`);
  assert.deepEqual(missing, [], "supabase.yml path filter misses inputs read by root offline tests");
});

/** apps/web/src modules a root vm-loader test evaluates, plus their `@/` and relative imports. */
function rootVmModuleClosure(rel) {
  const text = read(rel);
  const srcMatch = text.match(/new URL\(\s*['"](\.\.\/apps\/web\/src\/)['"]\s*,\s*import\.meta\.url\s*\)/);
  assert.ok(srcMatch, `${rel}: production source root not found`);
  const src = path.posix.normalize(path.posix.join(path.posix.dirname(rel), srcMatch[1]));
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    assert.ok(existsSync(path.join(root, file)), `${rel} loads missing module ${file}`);
    seen.add(file);
    for (const m of read(file).matchAll(/(?:from|import)\s*\(?\s*["']((?:@\/|\.\.?\/)[^"']+)["']/g)) {
      let next = m[1].startsWith("@/")
        ? path.posix.join(src, m[1].slice(2))
        : path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
      if (!/\.(ts|tsx|mts|mjs|js)$/.test(next)) next += ".ts";
      visit(next);
    }
  };
  const entries = [...text.matchAll(/\bload\(\s*['"]([^'"]+\.ts)['"]\s*\)/g)].map((m) => m[1]);
  assert.ok(entries.length > 0, `${rel}: no production modules loaded`);
  for (const entry of new Set(entries)) visit(path.posix.join(src, entry));
  return [...seen];
}

test("root auth/ownership suite runs offline with its vm-modules flag and every module it evaluates triggers that job", () => {
  const rel = "scripts/army-auth-ownership.test.mjs";
  assert.ok(existsSync(path.join(root, rel)), `${rel} missing`);
  assert.match(read(rel), /vm\.SourceTextModule/, `${rel} no longer needs --experimental-vm-modules; revisit this rule`);
  const yml = supabase();
  const validate = jobBlock(yml, "validate");
  const runs = validate.split("\n").filter((l) => l.trim().startsWith("run: ") && l.includes(rel));
  assert.deepEqual(runs.map((l) => l.trim()), [`run: node --experimental-vm-modules --test ${rel}`],
    "auth suite must run exactly once in Supabase validate with --experimental-vm-modules");
  assert.ok(!/^\s+(continue-on-error|if):/m.test(validate), "validate job steps must not be skippable or non-blocking");
  assert.equal(pkg().scripts["test:army-auth-ownership"], `node --experimental-vm-modules --test ../../${rel}`, "local alias drifted");
  const modules = rootVmModuleClosure(rel);
  for (const must of ["apps/web/src/app/actions/studio.ts", "apps/web/src/app/actions/media-report.ts", "apps/web/src/app/actions/moderation-reports.ts", "apps/web/src/app/actions/owner-media-status.ts"]) {
    assert.ok(modules.includes(must), `module closure lost ${must}`);
  }
  for (const event of ["push", "pull_request"]) {
    const paths = triggerPaths(yml, event);
    const missing = [rel, ...modules].filter((f) => !covered(paths, f));
    assert.deepEqual(missing, [], `supabase.yml ${event} filter misses auth suite source or evaluated modules`);
  }
});

test("apps/web integration suites run by the Supabase rls job trigger it when they or their imports change", () => {
  const yml = supabase();
  const rls = jobBlock(yml, "rls");
  const paths = triggerPaths(yml, "pull_request");
  const scripts = pkg().scripts;
  const names = [...rls.matchAll(/run: npm run (test:[a-z0-9-]+)/g)].map((m) => m[1]);
  const viaShell = [...rls.matchAll(/npm run (test:[a-z0-9-]+)/g)].map((m) => m[1]);
  const missing = [];
  for (const name of new Set([...names, ...viaShell])) {
    assert.ok(scripts[name], `rls job runs unregistered ${name}`);
    for (const rel of scriptFiles(scripts[name])) {
      for (const file of importClosure(`apps/web/${rel}`)) if (!covered(paths, file)) missing.push(`${name} -> ${file}`);
    }
  }
  assert.deepEqual(missing, [], "supabase.yml path filter misses rls-job integration test inputs");
});

test("Supabase workflow (rls build + invite HTTP journey, offline registration check) triggers for any apps/web input", () => {
  // The rls job runs `npm ci` + `npm run build` + an HTTP journey against the
  // built app, and the validate job's coverage check must run when a new,
  // possibly unregistered, web test is added. Import closures cannot see
  // route handlers, lockfile or build-only modules, so representative inputs
  // are probed explicitly (reviewer-reproduced missing paths).
  const yml = supabase();
  for (const event of ["push", "pull_request"]) {
    const paths = triggerPaths(yml, event);
    const missing = [
      "apps/web/src/app/api/invite/[token]/route.ts",
      "apps/web/src/app/api/invite/clear/route.ts",
      "apps/web/src/lib/referrals/prefill.ts",
      "apps/web/package-lock.json",
      "apps/web/scripts/new-unregistered-lane.test.mts",
    ].filter((probe) => !covered(paths, probe));
    assert.deepEqual(missing, [], `supabase.yml ${event} filter skips build/HTTP/registration inputs`);
  }
});

test("existing Supabase SQL suites, retirement TAP runner and permissions are preserved", () => {
  const yml = supabase();
  for (const sql of [
    "rls_policy_contract", "rls_access", "rls_security_negatives", "rls_followup_regressions",
    "rls_media_ownership", "rls_surf_drop_capture_lock", "rls_surf_session_manual",
    "rls_surf_session_confirmation", "surfhero_monthly_rankings", "media_galleries_and_footage_inbox",
    "rls_footage_matching", "rls_moderation_reports", "display_name_privacy",
    "video_duration_verification", "media_shakas",
  ]) assert.ok(yml.includes(`-f supabase/tests/${sql}.sql`), `SQL suite ${sql} dropped`);
  assert.ok(yml.includes("run: node scripts/run-retirement-tap.mjs"), "retirement TAP dropped");
  assert.ok(!/^permissions:/m.test(yml) && !/^permissions:/m.test(web()), "workflow permissions introduced/changed");
});

// ---------------------------------------------------------------------------
// Upload unknown-outcome slice: root retry fixture CI wiring + UI suite
// registration. Pure checkers are exercised against the real files AND against
// mutated copies, so a removed/weakened registration is a demonstrated failure.
// Text checks only: none of this is Storage, Auth, RLS or browser proof.
// ---------------------------------------------------------------------------
const UPLOAD_RETRY = "scripts/army-upload-retry.test.mjs";
const UPLOAD_RETRY_RUN = `run: node --experimental-vm-modules --experimental-strip-types --test ${UPLOAD_RETRY}`;
const UPLOAD_UI = "scripts/unknown-upload-transfer.test.mjs";

export function uploadRetryWiringProblems(yml) {
  const problems = [];
  const validate = jobBlock(yml, "validate");
  const runs = validate.split("\n").filter((l) => l.trim().startsWith("run: ") && l.includes(UPLOAD_RETRY)).map((l) => l.trim());
  if (runs.length !== 1) problems.push(`expected exactly one validate run of ${UPLOAD_RETRY}, found ${runs.length}`);
  else if (runs[0] !== UPLOAD_RETRY_RUN) problems.push(`wrong flags: ${runs[0]}`);
  if (/^\s+(continue-on-error|if):/m.test(validate)) problems.push("validate job has a conditional or non-blocking step");
  for (const event of ["push", "pull_request"]) {
    const paths = triggerPaths(yml, event) ?? [];
    if (!paths.includes(UPLOAD_RETRY)) problems.push(`${event} filter lacks literal ${UPLOAD_RETRY}`);
  }
  return problems;
}

export function uploadUiRegistrationProblems(scripts) {
  const problems = [];
  for (const key of ["smoke", "test:mvp-integration"]) {
    const cmd = scripts[key] ?? "";
    const n = cmd.split(/\s+/).filter((t) => t === UPLOAD_UI).length;
    if (n !== 1) problems.push(`${key} registers ${UPLOAD_UI} ${n} times`);
    for (const flag of ["--experimental-vm-modules", "--experimental-strip-types"]) {
      if (!cmd.split(/\s+/).includes(flag)) problems.push(`${key} lost ${flag}`);
    }
  }
  return problems;
}

test("root upload retry fixture runs exactly once, required, with both loader flags, and triggers on push and pull_request", () => {
  assert.ok(existsSync(path.join(root, UPLOAD_RETRY)), `${UPLOAD_RETRY} missing`);
  const text = read(UPLOAD_RETRY);
  assert.match(text, /vm\.SourceTextModule/, "fixture no longer needs --experimental-vm-modules; revisit this rule");
  assert.match(text, /stripTypeScriptTypes/, "fixture no longer needs --experimental-strip-types; revisit this rule");
  const yml = supabase();
  assert.deepEqual(uploadRetryWiringProblems(yml), []);
  for (const event of ["push", "pull_request"]) {
    const paths = triggerPaths(yml, event);
    const missing = rootTestInputs(UPLOAD_RETRY).filter((f) => !covered(paths, f));
    for (const m of text.matchAll(/^import\s+['"](\.\.\/apps\/web\/[^'"]+)['"]/gm)) {
      const dep = path.posix.normalize(path.posix.join(path.posix.dirname(UPLOAD_RETRY), m[1]));
      if (!covered(paths, dep)) missing.push(dep);
    }
    assert.deepEqual(missing, [], `supabase.yml ${event} filter misses retry fixture inputs`);
  }
});

test("upload retry wiring checker rejects removed, weakened, duplicated, conditional or untriggered registrations", () => {
  const yml = supabase();
  assert.ok(yml.includes(`        ${UPLOAD_RETRY_RUN}\n`), "positive control: real step line present");
  const mutations = {
    "step removed": yml.replace(`        ${UPLOAD_RETRY_RUN}\n`, ""),
    "vm flag dropped": yml.replace(UPLOAD_RETRY_RUN, UPLOAD_RETRY_RUN.replace("--experimental-vm-modules ", "")),
    "strip flag dropped": yml.replace(UPLOAD_RETRY_RUN, UPLOAD_RETRY_RUN.replace("--experimental-strip-types ", "")),
    "duplicated": yml.replace(`        ${UPLOAD_RETRY_RUN}\n`, `        ${UPLOAD_RETRY_RUN}\n      - name: dup\n        ${UPLOAD_RETRY_RUN}\n`),
    "conditional": yml.replace(`        ${UPLOAD_RETRY_RUN}\n`, `        if: \${{ false }}\n        ${UPLOAD_RETRY_RUN}\n`),
    "non-blocking": yml.replace(`        ${UPLOAD_RETRY_RUN}\n`, `        continue-on-error: true\n        ${UPLOAD_RETRY_RUN}\n`),
    "push path missing": yml.replace(`      - "${UPLOAD_RETRY}"\n`, ""),
    "pull_request path missing": (() => { const i = yml.lastIndexOf(`      - "${UPLOAD_RETRY}"\n`); return yml.slice(0, i) + yml.slice(i + `      - "${UPLOAD_RETRY}"\n`.length); })(),
  };
  for (const [name, mutated] of Object.entries(mutations)) {
    assert.notEqual(mutated, yml, `${name}: mutation did not apply`);
    assert.ok(uploadRetryWiringProblems(mutated).length > 0, `${name}: checker accepted a broken workflow`);
  }
});

test("UI unknown-upload suite is registered exactly once in smoke and mvp-integration with loader flags; checker rejects drift", () => {
  const scripts = pkg().scripts;
  assert.ok(existsSync(path.join(root, "apps/web", UPLOAD_UI)), `${UPLOAD_UI} missing`);
  assert.deepEqual(uploadUiRegistrationProblems(scripts), []);
  const drop = (cmd) => cmd.split(" ").filter((t) => t !== UPLOAD_UI).join(" ");
  const mutations = {
    "removed from smoke": { ...scripts, smoke: drop(scripts.smoke) },
    "removed from mvp-integration": { ...scripts, "test:mvp-integration": drop(scripts["test:mvp-integration"]) },
    "duplicated in smoke": { ...scripts, smoke: `${scripts.smoke} ${UPLOAD_UI}` },
    "vm flag dropped": { ...scripts, smoke: scripts.smoke.replace("--experimental-vm-modules ", "") },
    "strip flag dropped": { ...scripts, "test:mvp-integration": scripts["test:mvp-integration"].replace("--experimental-strip-types ", "") },
  };
  for (const [name, mutated] of Object.entries(mutations)) {
    assert.ok(uploadUiRegistrationProblems(mutated).length > 0, `${name}: checker accepted broken registration`);
  }
});

// Returned-error upload outcome fixture (root, mocked boundaries only).
const RETURNED = "scripts/returned-upload-outcome.test.mjs";
const RETURNED_RUN = `run: node --experimental-vm-modules --experimental-strip-types --test ${RETURNED}`;

export function returnedOutcomeWiringProblems(yml) {
  const problems = [];
  const validate = jobBlock(yml, "validate");
  const runs = validate.split("\n").filter((l) => l.trim().startsWith("run: ") && l.includes(RETURNED)).map((l) => l.trim());
  if (runs.length !== 1) problems.push(`expected exactly one validate run of ${RETURNED}, found ${runs.length}`);
  else if (runs[0] !== RETURNED_RUN) problems.push(`wrong flags: ${runs[0]}`);
  if (/^\s+(continue-on-error|if):/m.test(validate)) problems.push("validate job has a conditional or non-blocking step");
  for (const event of ["push", "pull_request"]) {
    if (!(triggerPaths(yml, event) ?? []).includes(RETURNED)) problems.push(`${event} filter lacks literal ${RETURNED}`);
  }
  return problems;
}

test("returned-error upload outcome fixture runs exactly once, required, with both loader flags, and triggers on push and pull_request", () => {
  assert.ok(existsSync(path.join(root, RETURNED)), `${RETURNED} missing`);
  const text = read(RETURNED);
  assert.match(text, /vm\.SourceTextModule/, "fixture no longer needs --experimental-vm-modules; revisit this rule");
  assert.match(text, /stripTypeScriptTypes/, "fixture no longer needs --experimental-strip-types; revisit this rule");
  const yml = supabase();
  assert.deepEqual(returnedOutcomeWiringProblems(yml), []);
  for (const event of ["push", "pull_request"]) {
    const missing = rootTestInputs(RETURNED).filter((f) => !covered(triggerPaths(yml, event), f));
    assert.deepEqual(missing, [], `supabase.yml ${event} filter misses returned-outcome fixture inputs`);
  }
});

test("returned-outcome wiring checker rejects removed, weakened, duplicated, conditional or untriggered registrations", () => {
  const yml = supabase();
  const line = `        ${RETURNED_RUN}\n`;
  const entry = `      - "${RETURNED}"\n`;
  assert.ok(yml.includes(line), "positive control: real step line present");
  const mutations = {
    "step removed": yml.replace(line, ""),
    "vm flag dropped": yml.replace(RETURNED_RUN, RETURNED_RUN.replace("--experimental-vm-modules ", "")),
    "strip flag dropped": yml.replace(RETURNED_RUN, RETURNED_RUN.replace("--experimental-strip-types ", "")),
    "duplicated": yml.replace(line, `${line}      - name: dup\n${line}`),
    "conditional": yml.replace(line, `        if: \${{ false }}\n${line}`),
    "non-blocking": yml.replace(line, `        continue-on-error: true\n${line}`),
    "push path missing": yml.replace(entry, ""),
    "pull_request path missing": (() => { const i = yml.lastIndexOf(entry); return yml.slice(0, i) + yml.slice(i + entry.length); })(),
  };
  for (const [name, mutated] of Object.entries(mutations)) {
    assert.notEqual(mutated, yml, `${name}: mutation did not apply`);
    assert.ok(returnedOutcomeWiringProblems(mutated).length > 0, `${name}: checker accepted a broken workflow`);
  }
});
