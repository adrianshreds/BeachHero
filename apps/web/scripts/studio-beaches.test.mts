import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("authenticated studio beach loading", () => {
  it("does not fall back to sample beach catalog IDs", () => {
    const source = readFileSync(
      path.join(root, "src/lib/media/beaches.ts"),
      "utf8",
    );
    assert.doesNotMatch(source, /getAllBeaches/);
    assert.doesNotMatch(source, /SAMPLE_BEACHES/);
    assert.match(source, /from\("beaches"\)/);
    assert.match(source, /Beaches unavailable|unavailable|No public beaches/i);
  });
});
