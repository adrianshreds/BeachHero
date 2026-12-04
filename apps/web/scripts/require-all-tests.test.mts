import assert from "node:assert/strict";
import { test } from "node:test";
import { testSummaryProblem } from "./lib/test-summary.mts";

const summary = (changes: Record<string, number> = {}) => Object.entries(
  { tests: 3, suites: 0, pass: 3, fail: 0, cancelled: 0, skipped: 0, todo: 0, ...changes },
).map(([name, count]) => `# ${name} ${count}`).join("\n");

test("a verification run passes only when every reported test ran and passed", () => {
  assert.equal(testSummaryProblem(summary()), null);
  assert.match(testSummaryProblem(summary({ pass: 2, skipped: 1 })) ?? "", /1 skipped/);
  assert.match(testSummaryProblem(summary({ pass: 2, todo: 1 })) ?? "", /1 todo/);
  assert.match(testSummaryProblem(summary({ pass: 2, fail: 1 })) ?? "", /1 fail/);
  assert.match(testSummaryProblem(summary({ pass: 2, cancelled: 1 })) ?? "", /1 cancelled/);
  assert.match(testSummaryProblem(summary({ tests: 0, pass: 0 })) ?? "", /No tests ran/);
  assert.match(testSummaryProblem("# tests 3\n# pass 3") ?? "", /No complete test summary/);
  // Test output printed earlier cannot stand in for the runner's own summary.
  assert.match(testSummaryProblem(`${summary()}\n${summary({ pass: 2, skipped: 1 })}`) ?? "", /1 skipped/);
});
