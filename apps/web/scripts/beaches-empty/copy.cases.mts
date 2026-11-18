/* eslint-disable @typescript-eslint/no-explicit-any -- Dynamic actual-module VM boundary only. */
// Loaded by scripts/beaches-empty-state.test.mts (shared umbrella registration).
// HERO-72: the public /beaches empty state must not show developer file
// instructions. Loads the ACTUAL page module through a TS transpile + VM
// sandbox and swaps only the catalog boundary for synthetic data. Supabase and
// auth throw if touched: the directory never needs a backend session.
// Search form visibility is HERO-71's concern, so the empty case here makes no
// claim about whether the form renders.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url), ts = require("typescript");
const beachesPage = "src/app/beaches/page.tsx";
const EMPTY_DESCRIPTION = "There are no beaches to browse yet.";

type SyntheticBeach = {
  id: string; slug: string; name: string; region: string; country: string;
  summary: string; highlights: string[]; status: "active" | "coming_soon";
};
const SYNTHETIC_BEACHES: SyntheticBeach[] = [
  { id: "beach_synthetic_cove", slug: "synthetic-cove", name: "Synthetic Cove", region: "Test Region", country: "Testland", summary: "Synthetic test beach.", highlights: ["Synthetic"], status: "active" },
  { id: "beach_fixture_point", slug: "fixture-point", name: "Fixture Point", region: "Test Region", country: "Testland", summary: "Synthetic test beach.", highlights: ["Synthetic"], status: "coming_soon" },
];

function setup(catalog: SyntheticBeach[]) {
  const backend: string[] = [];
  const loaded: Record<string, any> = {};
  const boundary: Record<string, any> = {
    "react/jsx-runtime": require("react/jsx-runtime"), react: React, "server-only": {},
    "next/link": { __esModule: true, default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children) },
    "next/navigation": { notFound: () => { throw Error("NOT_FOUND"); }, redirect: (url: string) => { throw Error("REDIRECT:" + url); } },
    "@/lib/supabase/server": { createClient: async () => { backend.push("createClient"); throw Error("backend_forbidden_in_beach_directory"); } },
    "@/lib/supabase/admin": { createAdminClient: () => { throw Error("privileged_client_forbidden"); } },
    "@/data/beaches": {
      SAMPLE_BEACHES: catalog,
      getAllBeaches: () => catalog,
      getBeachBySlug: (slug: string) => catalog.find((b) => b.slug === slug),
    },
  };
  function load(name: string): any {
    if (name in boundary) return boundary[name];
    if (name in loaded) return loaded[name];
    const path = name.startsWith("@/") ? "src/" + name.slice(2) : name;
    assert.ok(path.startsWith("src/") && !path.includes(".."), `unexpected import ${name}`);
    const file = resolve(path + (path.endsWith(".ts") || path.endsWith(".tsx") ? "" : existsSync(resolve(path + ".ts")) ? ".ts" : ".tsx"));
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Date, Intl, URL, URLSearchParams, console }, { filename: file, timeout: 1000 });
    return (loaded[name] = mod.exports);
  }
  return { load, backend };
}

async function renderBeaches(catalog: SyntheticBeach[], query: Record<string, unknown> = {}) {
  const s = setup(catalog);
  const page = s.load(beachesPage).default;
  try {
    const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve(query) }));
    return { html, redirect: null as string | null, backend: s.backend };
  } catch (error: any) {
    const m = /^REDIRECT:(.*)$/.exec(error?.message ?? "");
    if (!m) throw error;
    return { html: "", redirect: m[1], backend: s.backend };
  }
}

function assertNoDeveloperInstructions(html: string) {
  assert.doesNotMatch(html, /src\/data/, "no source paths");
  assert.doesNotMatch(html, /beaches\.ts/, "no source file names");
  assert.doesNotMatch(html, /temporary beach records/i, "no developer instructions");
  assert.doesNotMatch(html, /while building/i, "no build-time instructions");
  assert.doesNotMatch(html, /sample catalog is empty/i, "old developer description removed");
}

test("empty catalog: /beaches shows the public empty-state description", async () => {
  const { html, redirect, backend } = await renderBeaches([]);
  assert.equal(redirect, null);
  assert.deepEqual(backend, [], "no auth/session/DB dependency");
  assertNoDeveloperInstructions(html);
  const status = /<div role="status"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  assert.match(status, /<p[^>]*>No beaches listed<\/p>/, "empty-state heading preserved");
  assert.match(status, new RegExp(`<p[^>]*>${EMPTY_DESCRIPTION.replace(/\./g, "\\.")}</p>`), "new description inside the empty state");
  assert.match(html, /<h1[^>]*>\s*Surf beach directory/, "page heading preserved");
  assert.doesNotMatch(html, /href="\/beaches\//, "no beach cards");
});

test("empty catalog: an invalid stale query still shows the public description only", async () => {
  const { html, redirect, backend } = await renderBeaches([], { beach: "synthetic-cove", captureDate: "2024-02-29" });
  assert.equal(redirect, null, "never redirects to a beach that is not listed");
  assert.deepEqual(backend, []);
  assertNoDeveloperInstructions(html);
  assert.match(html, /No beaches listed/);
  assert.ok(html.includes(EMPTY_DESCRIPTION));
});

test("populated catalog: /beaches keeps the search form and cards with no empty state", async () => {
  const { html, redirect, backend } = await renderBeaches(SYNTHETIC_BEACHES);
  assert.equal(redirect, null);
  assert.deepEqual(backend, []);
  assertNoDeveloperInstructions(html);
  const form = /<form[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(form, /method="get"/);
  assert.match(form, /action="\/beaches"/);
  assert.match(form, /role="search"/);
  assert.match(html, /<select[^>]*name="beach"[^>]*required/);
  assert.match(html, /<option value="synthetic-cove">Synthetic Cove<\/option>/);
  assert.match(html, /<option value="fixture-point">Fixture Point<\/option>/);
  assert.match(html, /name="captureDate"/);
  assert.match(html, /<button type="submit"[^>]*>Search public media<\/button>/);
  assert.match(html, /href="\/beaches\/synthetic-cove"/);
  assert.match(html, /href="\/beaches\/fixture-point"/);
  assert.doesNotMatch(html, /role="status"/, "no empty state");
  assert.doesNotMatch(html, /No beaches listed/);
  assert.ok(!html.includes(EMPTY_DESCRIPTION));
});

test("populated catalog: valid submission redirects and invalid one shows form errors", async () => {
  const ok = await renderBeaches(SYNTHETIC_BEACHES, { beach: "synthetic-cove", captureDate: "2024-02-29" });
  assert.equal(ok.redirect, "/beaches/synthetic-cove?captureDate=2024-02-29");
  const bad = await renderBeaches(SYNTHETIC_BEACHES, { beach: "synthetic-cove", captureDate: "2023-02-29" });
  assert.equal(bad.redirect, null);
  assert.match(bad.html, /<form\b/);
  assert.match(bad.html, /role="alert"/);
  assert.match(bad.html, /<option value="synthetic-cove" selected=""/);
});
