import assert from "node:assert/strict";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

import { evaluateReadiness, readEvidence } from "./web-readiness.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const MANUAL_NAMES = [
  "releaseApproval", "appDeploymentApproval", "hostedMigrationApproval",
  "environmentAdministrationApproval", "pilotInvitationApproval",
  "monitoringOwnerAssigned", "incidentOwnerAssigned", "mediaRemovalDrillPerformed",
  "backupRestoreDrillPerformed", "applicationRollbackDrillPerformed",
  "databaseRollbackDrillPerformed",
];

function fixture({ checkStatus = "passed", checkSha = SHA, performed = true } = {}) {
  return {
    schemaVersion: 1,
    commitSha: SHA,
    repositoryChecks: Object.fromEntries(
      ["prGate"].map((name) => [name, { status: checkStatus, commitSha: checkSha }]),
    ),
    manualGates: Object.fromEntries(
      MANUAL_NAMES.map((name) => [name, { performed, evidenceRef: `ticket:${name}` }]),
    ),
  };
}

test("complete typed evidence can produce a pass", () => {
  const result = evaluateReadiness(fixture());
  assert.equal(result.verdict, "pass");
  assert.equal(result.releaseReady, true);
});

test("missing evidence fails strict shape validation", () => {
  const value = fixture();
  delete value.repositoryChecks.prGate;
  const result = evaluateReadiness(value);
  assert.equal(result.verdict, "fail");
  assert.equal(result.releaseReady, false);
  assert.match(result.errors.join("\n"), /repositoryChecks/);
});

test("failed or stale repository prerequisites cannot yield release-ready", () => {
  const failed = evaluateReadiness(fixture({ checkStatus: "failed" }));
  const stale = evaluateReadiness(fixture({ checkSha: "abcdef0123456789abcdef0123456789abcdef01" }));
  assert.equal(failed.releaseReady, false);
  assert.equal(failed.verdict, "fail");
  assert.equal(stale.releaseReady, false);
  assert.ok(stale.repositoryChecks.every((item) => item.result === "fail"));
});

test("strings and truthy garbage are not accepted as performed gates", () => {
  const value = fixture();
  value.manualGates.releaseApproval.performed = "yes";
  value.repositoryChecks.prGate.status = true;
  const result = evaluateReadiness(value);
  assert.equal(result.releaseReady, false);
  assert.match(result.errors.join("\n"), /must be a boolean/);
  assert.match(result.errors.join("\n"), /must be passed or failed/);
});

test("unperformed manual gates report manual-required", () => {
  const result = evaluateReadiness(fixture({ performed: false }));
  assert.equal(result.verdict, "manual-required");
  assert.equal(result.releaseReady, false);
  assert.ok(result.manualGates.every((gate) => gate.result === "manual-required"));
});

test("explicit caller-owned fixture under .paperclip-evidence is read and cleaned", async (t) => {
  const directory = resolve(".paperclip-evidence", `web-readiness-test-${process.pid}-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = resolve(directory, "evidence.json");
  await writeFile(path, JSON.stringify(fixture()), "utf8");
  assert.deepEqual(await readEvidence(path), fixture());
});

test("secret-like and environment filenames are rejected without reading them", async () => {
  for (const name of [".env", ".env.local", "auth.json", "tokens.json", "service_role.json", "credentials.json", "client_secret.json", "private-key.json"]) {
    await assert.rejects(readEvidence(resolve(".paperclip-evidence", "missing", name)), {
      message: "Evidence path is not an allowed non-secret JSON file.",
    });
  }
});

test("symlink aliases are rejected even when their target is a safe synthetic fixture", async (t) => {
  const directory = resolve(".paperclip-evidence", `web-readiness-link-${process.pid}-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(resolve(directory, "safe.json"), JSON.stringify(fixture()), "utf8");
  await symlink("safe.json", resolve(directory, "alias.json"));
  await assert.rejects(readEvidence(resolve(directory, "alias.json")), {
    message: "Evidence path is not an allowed non-secret JSON file.",
  });
});

test("symlinked parent directories are rejected before evidence reads", async (t) => {
  const directory = resolve(".paperclip-evidence", `web-readiness-parent-${process.pid}-${Date.now()}`);
  const target = resolve(directory, "real");
  await mkdir(target, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(resolve(target, "evidence.json"), JSON.stringify(fixture()), "utf8");
  await symlink(target, resolve(directory, "alias"), "dir");
  await assert.rejects(readEvidence(resolve(directory, "alias", "evidence.json")), {
    message: "Evidence path is not an allowed non-secret JSON file.",
  });
});

test("manual evidence references are never copied into reporter output", () => {
  const value = fixture({ performed: false });
  value.manualGates.releaseApproval.evidenceRef = "SYNTHETIC-REFERENCE-SENTINEL";
  assert.doesNotMatch(JSON.stringify(evaluateReadiness(value)), /SYNTHETIC-REFERENCE-SENTINEL/);
});

test("CLI parse and filesystem failures use fixed safe output", async (t) => {
  const directory = resolve(".paperclip-evidence", `web-readiness-invalid-${process.pid}-${Date.now()}`);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const invalidPath = resolve(directory, "invalid.json");
  await writeFile(invalidPath, '{"SYNTHETIC-PARSE-SENTINEL":', "utf8");

  const invalid = spawnSync(process.execPath, ["scripts/web-readiness.mjs", "--evidence", invalidPath], { encoding: "utf8" });
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(`${invalid.stdout}${invalid.stderr}`, /SYNTHETIC-PARSE-SENTINEL|web-readiness-invalid/);

  const secret = spawnSync(process.execPath, ["scripts/web-readiness.mjs", "--evidence", "SYNTHETIC-PATH-SENTINEL.env"], { encoding: "utf8" });
  assert.equal(secret.status, 2);
  assert.doesNotMatch(`${secret.stdout}${secret.stderr}`, /SYNTHETIC-PATH-SENTINEL/);
});

test("path-filtered check names cannot be supplied as applicability waivers", () => {
  for (const status of ["not-applicable", true, 1]) {
    const value = fixture();
    value.repositoryChecks.web = { status, commitSha: SHA };
    const result = evaluateReadiness(value);
    assert.equal(result.releaseReady, false);
    assert.match(result.errors.join("\n"), /repositoryChecks must contain only: prGate/);
  }
});

test("CLI help exits zero and default verdict intentionally exits nonzero", () => {
  const help = spawnSync(process.execPath, ["scripts/web-readiness.mjs", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /advisory tool/i);
  const defaultRun = spawnSync(process.execPath, ["scripts/web-readiness.mjs"], { encoding: "utf8" });
  assert.equal(defaultRun.status, 1);
  assert.equal(JSON.parse(defaultRun.stdout).releaseReady, false);
});
