#!/usr/bin/env node

import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const REQUIRED_REPO_CHECKS = ["prGate"];
const REQUIRED_MANUAL_GATES = [
  "releaseApproval",
  "appDeploymentApproval",
  "hostedMigrationApproval",
  "environmentAdministrationApproval",
  "pilotInvitationApproval",
  "monitoringOwnerAssigned",
  "incidentOwnerAssigned",
  "mediaRemovalDrillPerformed",
  "backupRestoreDrillPerformed",
  "applicationRollbackDrillPerformed",
  "databaseRollbackDrillPerformed",
];

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, allowed) {
  return object(value) && Object.keys(value).every((key) => allowed.includes(key));
}

export function validateEvidence(value) {
  const errors = [];
  const topKeys = ["schemaVersion", "commitSha", "repositoryChecks", "manualGates"];
  if (!exactKeys(value, topKeys)) errors.push("evidence must be an object with only documented fields");
  if (value?.schemaVersion !== 1) errors.push("schemaVersion must be the number 1");
  if (typeof value?.commitSha !== "string" || !SHA_PATTERN.test(value.commitSha)) {
    errors.push("commitSha must be a lowercase 40-character Git SHA");
  }

  if (!exactKeys(value?.repositoryChecks, REQUIRED_REPO_CHECKS)) {
    errors.push(`repositoryChecks must contain only: ${REQUIRED_REPO_CHECKS.join(", ")}`);
  }
  for (const name of REQUIRED_REPO_CHECKS) {
    const check = value?.repositoryChecks?.[name];
    if (!exactKeys(check, ["status", "commitSha"])) {
      errors.push(`repositoryChecks.${name} must contain only status and commitSha`);
      continue;
    }
    if (!(["passed", "failed"].includes(check.status))) {
      errors.push(`repositoryChecks.${name}.status must be passed or failed`);
    }
    if (typeof check.commitSha !== "string" || !SHA_PATTERN.test(check.commitSha)) {
      errors.push(`repositoryChecks.${name}.commitSha must be a lowercase 40-character Git SHA`);
    }
  }

  if (!exactKeys(value?.manualGates, REQUIRED_MANUAL_GATES)) {
    errors.push(`manualGates must contain only: ${REQUIRED_MANUAL_GATES.join(", ")}`);
  }
  for (const name of REQUIRED_MANUAL_GATES) {
    const gate = value?.manualGates?.[name];
    if (!exactKeys(gate, ["performed", "evidenceRef"])) {
      errors.push(`manualGates.${name} must contain only performed and evidenceRef`);
      continue;
    }
    if (typeof gate.performed !== "boolean") {
      errors.push(`manualGates.${name}.performed must be a boolean`);
    }
    if (typeof gate.evidenceRef !== "string" || gate.evidenceRef.trim().length === 0) {
      errors.push(`manualGates.${name}.evidenceRef must be a non-empty non-secret reference`);
    }
  }
  return errors;
}

export function evaluateReadiness(evidence) {
  const validationErrors = validateEvidence(evidence);
  if (validationErrors.length > 0) {
    return {
      schemaVersion: 1,
      verdict: "fail",
      releaseReady: false,
      summary: "Evidence is invalid; release readiness cannot be established.",
      repositoryChecks: [],
      manualGates: [],
      errors: validationErrors,
    };
  }

  const repositoryChecks = REQUIRED_REPO_CHECKS.map((name) => {
    const check = evidence.repositoryChecks[name];
    const passed = check.status === "passed" && check.commitSha === evidence.commitSha;
    return {
      name,
      result: passed ? "pass" : "fail",
      reason: check.status !== "passed"
        ? "reported check did not pass"
        : check.commitSha !== evidence.commitSha
          ? "check is not for the proposed commit"
          : "passed for proposed commit",
    };
  });
  const manualGates = REQUIRED_MANUAL_GATES.map((name) => ({
    name,
    result: evidence.manualGates[name].performed ? "pass" : "manual-required",
  }));
  const repositoryPassed = repositoryChecks.every((check) => check.result === "pass");
  const manualPassed = manualGates.every((gate) => gate.result === "pass");
  const releaseReady = repositoryPassed && manualPassed;
  return {
    schemaVersion: 1,
    verdict: releaseReady ? "pass" : repositoryPassed ? "manual-required" : "fail",
    releaseReady,
    summary: releaseReady
      ? "All supplied repository and manual evidence gates are satisfied."
      : "Release is not ready; failed or manual-required gates remain.",
    repositoryChecks,
    manualGates,
    errors: [],
  };
}

export async function readEvidence(path) {
  const name = basename(path).toLowerCase();
  const prohibitedName = name === ".env"
    || name.startsWith(".env.")
    || /(^|[._-])(auth|token|tokens|credential|credentials|secret|secrets|private[._-]?key|service[._-]?(account|role)|api[._-]?key)([._-]|$)/.test(name);
  if (extname(name) !== ".json" || prohibitedName) {
    throw new Error("Evidence path is not an allowed non-secret JSON file.");
  }
  const absolutePath = resolve(path);
  // Canonical equality rejects aliases in ancestor components as well as leaves.
  // This advisory local CLI is not an adversarial filesystem isolation boundary.
  if (await realpath(absolutePath) !== absolutePath) {
    throw new Error("Evidence path is not an allowed non-secret JSON file.");
  }
  const metadata = await lstat(absolutePath);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error("Evidence path is not an allowed non-secret JSON file.");
  }
  const text = await readFile(absolutePath, "utf8");
  return JSON.parse(text);
}

function usage() {
  return `BeachHero offline web readiness reporter

Usage:
  node scripts/web-readiness.mjs --evidence <path>
  node scripts/web-readiness.mjs --help

This advisory tool reads one explicit, non-secret JSON evidence file. It performs
no network, environment, database, service, deployment, or mutation operations.
Exit 0 means every supplied gate passed. Exit 1 means failed/manual-required.
Exit 2 means invalid arguments or unreadable/invalid evidence. Without --evidence,
the tool intentionally reports manual-required and exits 1.`;
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log(usage());
    return 0;
  }
  if (argv.length === 0) {
    console.log(JSON.stringify({
      schemaVersion: 1,
      verdict: "manual-required",
      releaseReady: false,
      summary: "No evidence file supplied; external approvals and drills remain manual-required.",
      repositoryChecks: [],
      manualGates: REQUIRED_MANUAL_GATES.map((name) => ({ name, result: "manual-required" })),
      errors: [],
    }, null, 2));
    return 1;
  }
  if (argv.length !== 2 || argv[0] !== "--evidence") {
    console.error(usage());
    return 2;
  }
  try {
    const result = evaluateReadiness(await readEvidence(resolve(argv[1])));
    console.log(JSON.stringify(result, null, 2));
    return result.releaseReady ? 0 : 1;
  } catch (error) {
    console.error(JSON.stringify({
      schemaVersion: 1,
      verdict: "fail",
      releaseReady: false,
      summary: "Evidence could not be read or parsed.",
      errors: ["Evidence input was rejected, unreadable, or invalid JSON."],
    }, null, 2));
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
