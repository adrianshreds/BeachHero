import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const webRoot = resolve(import.meta.dirname, "..");

const segments = [
  { file: "src/app/app/not-found.tsx", home: "/app", message: "This claim or session doesn't exist or isn't yours." },
  { file: "src/app/studio/not-found.tsx", home: "/studio", message: "This drop or claim doesn't exist or isn't yours." },
  { file: "src/app/mod/not-found.tsx", home: "/mod", message: "This report, dispute or session doesn't exist." },
];

for (const { file, home, message } of segments) {
  test(`${file} renders a segment-specific not-found inside the shell`, () => {
    const path = resolve(webRoot, file);
    assert.ok(existsSync(path), `${file} exists`);
    const source = readFileSync(path, "utf8");
    assert.match(source, /export default function \w+\(/, "exports a default function");
    assert.ok(source.includes(`title="${message}"`), "segment-specific message");
    assert.ok(source.includes(`href="${home}"`), `links back to ${home}`);
    assert.doesNotMatch(source, /<main\b/, "renders inside the segment layout's <main>, not a second one");
  });
}
