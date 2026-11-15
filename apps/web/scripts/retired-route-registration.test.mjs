import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const suite = "scripts/retired-route-redirects.test.mts";

for (const name of ["smoke", "test:mvp-integration"]) {
  test(`${name} registers retired-route redirects exactly once in the Node test command`, () => {
    const tokens = scripts[name].trim().split(/\s+/);
    assert.equal(tokens[0], "node");
    assert.ok(tokens.includes("--experimental-vm-modules"));
    assert.ok(tokens.includes("--experimental-strip-types"));
    assert.ok(tokens.includes("--test"));
    assert.equal(tokens.filter((token) => token === suite).length, 1, `${name} must register ${suite} exactly once`);
    assert.ok(tokens.indexOf(suite) > tokens.indexOf("--test"));
  });
}
