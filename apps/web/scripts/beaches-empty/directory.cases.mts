/* eslint-disable @typescript-eslint/no-explicit-any -- Dynamic actual-module VM boundary only. */
// Loaded by scripts/beaches-empty-state.test.mts (shared umbrella registration).
// HERO-71: /beaches must not render an unusable search form when the public
// beach catalog is empty. Loads the ACTUAL page module through a TS transpile +
// VM sandbox and swaps only the catalog boundary for synthetic data. Supabase
// and auth throw if touched: the directory never needs a backend session.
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

function assertNoSearchForm(html: string) {
  assert.doesNotMatch(html, /<form\b/, "no search form");
  assert.doesNotMatch(html, /role="search"/, "no search landmark");
  assert.doesNotMatch(html, /<select\b/, "no beach selector");
  assert.doesNotMatch(html, /name="captureDate"/, "no capture date input");
  assert.doesNotMatch(html, /Choose a beach/, "no disabled-placeholder-only selector");
  assert.doesNotMatch(html, /Search public media/, "no submit button that cannot submit");
  assert.doesNotMatch(html, /type="submit"/);
}

test("empty catalog: /beaches renders the empty state without the unusable search form", async () => {
  const { html, redirect, backend } = await renderBeaches([]);
  assert.equal(redirect, null);
  assert.deepEqual(backend, [], "no auth/session/DB dependency");
  assertNoSearchForm(html);
  // Copy-agnostic on purpose: HERO-72 owns the empty-state description text.
  const status = /<div role="status"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  assert.match(status, /<p[^>]*>No beaches listed<\/p>/, "empty-state heading preserved");
  const paragraphs = [...status.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map((m) => m[1].trim());
  assert.equal(paragraphs.length, 2, "empty state keeps a heading and one description");
  assert.ok(paragraphs[1].length > 0, "empty-state description is not blank");
  assert.match(html, /<h1[^>]*>\s*Surf beach directory/, "page heading preserved");
  assert.doesNotMatch(html, /href="\/beaches\//, "no beach cards");
});

for (const query of [
  { beach: "synthetic-cove", captureDate: "2024-02-29" },
  { captureDate: "2024-02-29" },
  { beach: "//evil.test" },
]) {
  test(`empty catalog: stale submission ${JSON.stringify(query)} still shows only the empty state`, async () => {
    const { html, redirect, backend } = await renderBeaches([], query);
    assert.equal(redirect, null, "never redirects to a beach that is not listed");
    assert.deepEqual(backend, []);
    assertNoSearchForm(html);
    assert.doesNotMatch(html, /role="alert"/, "no orphaned field errors without their form");
    assert.match(html, /No beaches listed/);
  });
}

test("populated catalog: /beaches keeps the GET search form and the beach cards", async () => {
  const { html, redirect, backend } = await renderBeaches(SYNTHETIC_BEACHES);
  assert.equal(redirect, null);
  assert.deepEqual(backend, []);
  const form = /<form[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(form, /method="get"/);
  assert.match(form, /action="\/beaches"/);
  assert.match(form, /role="search"/);
  assert.match(html, /<select[^>]*name="beach"[^>]*required/);
  assert.match(html, /<option value="" disabled=""[^>]*>Choose a beach<\/option>/);
  assert.match(html, /<option value="synthetic-cove">Synthetic Cove<\/option>/);
  assert.match(html, /<option value="fixture-point">Fixture Point<\/option>/);
  assert.match(html, /name="captureDate"/);
  assert.match(html, /<button type="submit"[^>]*>Search public media<\/button>/);
  assert.match(html, /href="\/beaches\/synthetic-cove"/);
  assert.match(html, /href="\/beaches\/fixture-point"/);
  assert.doesNotMatch(html, /No beaches listed/);
});

test("populated catalog: valid submission still redirects and invalid one shows form errors", async () => {
  const ok = await renderBeaches(SYNTHETIC_BEACHES, { beach: "synthetic-cove", captureDate: "2024-02-29" });
  assert.equal(ok.redirect, "/beaches/synthetic-cove?captureDate=2024-02-29");
  const bad = await renderBeaches(SYNTHETIC_BEACHES, { beach: "synthetic-cove", captureDate: "2023-02-29" });
  assert.equal(bad.redirect, null);
  assert.match(bad.html, /<form\b/);
  assert.match(bad.html, /role="alert"/);
  assert.match(bad.html, /<option value="synthetic-cove" selected=""/);
});
