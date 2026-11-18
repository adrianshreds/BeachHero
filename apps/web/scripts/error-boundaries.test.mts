import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const webRoot = resolve(import.meta.dirname, "..");

const boundaries = [
  { file: "src/app/error.tsx", home: "/" },
  { file: "src/app/app/error.tsx", home: "/app" },
  { file: "src/app/studio/error.tsx", home: "/studio" },
  { file: "src/app/mod/error.tsx", home: "/mod" },
];

for (const { file, home } of boundaries) {
  test(`${file} is a client error boundary with a way back`, () => {
    const path = resolve(webRoot, file);
    assert.ok(existsSync(path), `${file} exists`);
    const source = readFileSync(path, "utf8");
    assert.match(source, /^"use client";/, "starts with \"use client\"");
    assert.match(source, /export default function \w+\(/, "exports a default function");
    assert.match(source, /onClick=\{\(\) => retry\(\)\}/, "Try again re-runs the segment");
    assert.match(source, />\s*Try again\s*</, "visible Try again label");
    assert.ok(source.includes(`href="${home}"`), `links back to ${home}`);
    assert.match(source, /variant="error"/, "uses the shared StatePanel error look");
  });
}
