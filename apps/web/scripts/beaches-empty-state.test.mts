// Shared registration point for the /beaches empty-state suites (HERO-71, HERO-72).
// package.json registers this one explicit file in smoke and test:mvp-integration,
// so independent drafts compose without each editing the same script line. Each
// suite lives in scripts/beaches-empty/<name>.cases.mts and registers its own
// node:test cases when imported. Those files are deliberately not *.test.mts so
// the offline registration checker only sees this umbrella.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

const suiteDir = new URL("./beaches-empty/", import.meta.url);
const suites = readdirSync(suiteDir).filter((f) => f.endsWith(".cases.mts")).sort();

test("beaches empty-state umbrella discovers at least one suite", () => {
  assert.ok(suites.length > 0, "no scripts/beaches-empty/*.cases.mts suites found");
});

for (const file of suites) await import(new URL(file, suiteDir).href);
