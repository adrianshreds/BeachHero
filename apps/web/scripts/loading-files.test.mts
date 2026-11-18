import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const appRoot = resolve(import.meta.dirname, "..", "src", "app");

// HERO-55: data-fetching routes that await Supabase before rendering.
const LIVE_ROUTES: Array<[route: string, title: string]> = [
  ["app/footage/[candidateId]", "Loading footage match…"],
  ["mod/reports", "Loading reports…"],
  ["mod/reports/[id]", "Loading report…"],
  ["onboarding/find-footage/results", "Loading results…"],
  ["invite/[token]", "Loading invite…"],
];

// Listed in HERO-55 but they render synchronously today (retired stubs, notFound()
// redirects or static marketing copy), so a route-specific loading state would never
// show. Rankings also keep the neutral parent copy from HERO-47.
const NO_FETCH_ROUTES = [
  "app/claims/[id]",
  "mod/sessions",
  "mod/sessions/[id]",
  "mod/disputes/[id]",
  "studio/claims/[id]",
  "rankings/surfhero",
  "rankings/beachhero",
  "photographers",
];

for (const [route, title] of LIVE_ROUTES) {
  test(`/${route} has a specific loading state`, () => {
    const file = resolve(appRoot, route, "loading.tsx");
    assert.ok(existsSync(file), `${route}/loading.tsx exists`);
    const source = readFileSync(file, "utf8");
    assert.match(source, /export default function \w+\(/, "exports a default function");
    assert.ok(source.includes(`<StatePanel variant="loading" title="${title}" />`), "uses the shared loading panel");
  });
}

for (const route of NO_FETCH_ROUTES) {
  test(`/${route} still renders without awaiting data (no loading.tsx needed)`, () => {
    const page = readFileSync(resolve(appRoot, route, "page.tsx"), "utf8");
    assert.doesNotMatch(page, /\bawait\b/, `${route} started fetching data: give it a loading.tsx and move it to LIVE_ROUTES`);
    assert.equal(existsSync(resolve(appRoot, route, "loading.tsx")), false);
  });
}

test("HERO-55 covers all 13 listed routes", () => {
  assert.equal(LIVE_ROUTES.length + NO_FETCH_ROUTES.length, 13);
});
