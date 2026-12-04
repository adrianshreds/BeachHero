import assert from "node:assert/strict";
import { test } from "node:test";
import { requireHighlightRows } from "./lib/shaka-expectation.mts";

test("a missing or failing Shaka highlight query fails the check with its reason", () => {
  for (const [result, reason] of [
    [{ data: null, error: { code: "PGRST202", message: "Could not find the function" } }, /PGRST202 Could not find the function/],
    [{ data: null, error: { message: "fetch failed" } }, /no code fetch failed/],
    [{ data: null, error: null }, /no row list returned/],
  ] as const) {
    assert.throws(() => requireHighlightRows(result), reason);
  }
  assert.deepEqual(requireHighlightRows({ data: [], error: null }), []);
});
