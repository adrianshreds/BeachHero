import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const suites = [
  "scripts/marketing-home.test.mjs",
  "scripts/discovery-metadata.test.mjs",
  "scripts/gallery-recovery.test.mjs",
  "scripts/frontdoor-registration.test.mjs",
  "scripts/smoke-home-composition.test.mjs",
  "scripts/webpack-tailwind.test.mjs",
  "scripts/mvp-integration.test.mjs",
  "scripts/public-gallery-date.test.mts",
];

for (const name of ["smoke", "test:mvp-integration", "test:frontdoor"]) {
  test(`${name} executes each frontdoor contract suite exactly once`, () => {
    assert.equal(typeof scripts[name], "string", `${name} must exist`);
    const tokens = scripts[name].trim().split(/\s+/);
    assert.equal(tokens[0], "node");
    assert.ok(tokens.includes("--experimental-strip-types"));
    assert.ok(tokens.includes("--test"));
    assert.ok(!tokens.some(token => /[;&|]/.test(token)), "suites must be arguments to the test runner");
    assert.ok(!tokens.some(token => /^--test-(?:name-pattern|skip-pattern|only)/.test(token)), "no test filtering");
    for (const suite of suites) {
      assert.equal(tokens.filter(token => token === suite).length, 1, `${name}: ${suite}`);
      assert.ok(tokens.indexOf(suite) > tokens.indexOf("--test"));
    }
    if (name === "test:frontdoor") {
      assert.deepEqual(tokens.slice(tokens.indexOf("--test") + 1).sort(), [...suites].sort());
    }
  });
}
