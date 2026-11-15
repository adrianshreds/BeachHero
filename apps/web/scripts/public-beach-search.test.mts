/* eslint-disable @typescript-eslint/no-explicit-any -- Dynamic actual-module VM boundary only. */
// HERO-45 lane 3: simple anonymous public search (beach + capture date only).
// Loads the ACTUAL production modules through a TS transpile + VM sandbox with
// injected boundaries. Supabase/auth are stubs that throw if touched: the
// search entry must work without any backend session.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url), ts = require("typescript");
const searchLib = "src/lib/media/public-search.ts", beachesPage = "src/app/beaches/page.tsx";

function setup(options: { user?: boolean } = {}) {
  const backend: string[] = [];
  const client = {
    auth: { getUser: async () => { backend.push("auth"); return { data: { user: options.user ? { id: "u" } : null } }; } },
    from: (table: string) => { backend.push(`from:${table}`); throw Error("backend_forbidden_in_public_search"); },
  };
  const loaded: Record<string, any> = {};
  const boundary: Record<string, any> = {
    "react/jsx-runtime": require("react/jsx-runtime"), react: React, "server-only": {},
    "next/link": { __esModule: true, default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children) },
    "next/navigation": { notFound: () => { throw Error("NOT_FOUND"); }, redirect: (url: string) => { throw Error("REDIRECT:" + url); } },
    "@/lib/supabase/server": { createClient: async () => { backend.push("createClient"); return client; } },
    "@/lib/supabase/admin": { createAdminClient: () => { throw Error("privileged_client_forbidden"); } },
    "@/lib/auth/profile": { fetchUserRoles: async () => [] },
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
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
async function renderBeaches(query: Record<string, unknown>) {
  const s = setup();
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

// ---- pure resolver ---------------------------------------------------------
test("resolver: beach + valid leap capture date -> canonical filtered beach URL", () => {
  const r = setup().load(searchLib).resolvePublicBeachSearch({ beach: "rincon", captureDate: "2024-02-29" });
  assert.equal(r.kind, "redirect");
  assert.equal(r.href, "/beaches/rincon?captureDate=2024-02-29");
});
test("resolver: beach only -> unfiltered beach gallery (date optional)", () => {
  const r = setup().load(searchLib).resolvePublicBeachSearch({ beach: "trestles", captureDate: "" });
  assert.deepEqual({ kind: r.kind, href: r.href }, { kind: "redirect", href: "/beaches/trestles" });
});
test("resolver: no submission -> idle form without errors", () => {
  const r = setup().load(searchLib).resolvePublicBeachSearch({});
  assert.equal(r.kind, "form");
  assert.deepEqual(Object.keys(r.errors), []);
});
for (const beach of ["unknown-beach", "../admin", "//evil.test", "rincon?x=1", "RINCON", ["rincon"], ["rincon", "trestles"], 42, null, " "]) {
  test(`resolver: unknown/duplicate/malformed beach ${JSON.stringify(beach)} never redirects`, () => {
    const r = setup().load(searchLib).resolvePublicBeachSearch({ beach, captureDate: "2024-02-29" });
    assert.equal(r.kind, "form");
    assert.ok(r.errors.beach, "beach error shown");
  });
}
for (const captureDate of ["2023-02-29", "2024-04-31", "2024-2-29", "2024-02-29T00:00:00Z", "2024-02-29&report=1", ["2024-02-29"], ["2024-02-29", "2024-03-01"], 7]) {
  test(`resolver: invalid/duplicate date ${JSON.stringify(captureDate)} keeps beach, never broadens`, () => {
    const r = setup().load(searchLib).resolvePublicBeachSearch({ beach: "rincon", captureDate });
    assert.equal(r.kind, "form");
    assert.ok(r.errors.captureDate, "date error shown");
    assert.equal(r.values.beach, "rincon", "valid beach selection retained");
  });
}
test("resolver: advanced/map/matching params are ignored and never forwarded", () => {
  const r = setup().load(searchLib).resolvePublicBeachSearch({ beach: "rincon", captureDate: "2024-02-29", lat: "34.37", lng: "-119.47", radius: "5", time: "07:30", photographer: "p", match: "1", next: "//evil" } as any);
  assert.equal(r.href, "/beaches/rincon?captureDate=2024-02-29");
});
test("resolver: missing beach with date asks for beach (no all-beaches date search)", () => {
  const r = setup().load(searchLib).resolvePublicBeachSearch({ captureDate: "2024-02-29" });
  assert.equal(r.kind, "form");
  assert.ok(r.errors.beach);
  assert.equal(r.values.captureDate, "2024-02-29");
});

// ---- actual /beaches page --------------------------------------------------
test("actual /beaches renders anonymous GET form with only beach + capture date controls, no backend", async () => {
  const { html, redirect, backend } = await renderBeaches({});
  assert.equal(redirect, null);
  assert.deepEqual(backend, [], "no auth/session/DB dependency");
  const form = /<form[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(form, /method="get"/);
  assert.match(form, /action="\/beaches"/);
  assert.match(html, /<select[^>]*name="beach"/);
  assert.match(html, /<input[^>]*name="captureDate"[^>]*type="date"|<input[^>]*type="date"[^>]*name="captureDate"/);
  const names = [...html.matchAll(/name="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(names, ["beach", "captureDate"], "exactly two search controls");
  assert.match(html, /<option value="rincon"/);
  assert.match(html, /<option value="trestles"/);
  assert.doesNotMatch(html, /find-footage|\/app\/footage|map|radius|advanced/i);
  assert.match(html, /role="search"/);
  assert.doesNotMatch(html, /role="alert"/);
});
test("actual /beaches valid submission redirects to filtered beach results without backend", async () => {
  const r = await renderBeaches({ beach: "rincon", captureDate: "2024-02-29", lat: "1" });
  assert.equal(r.redirect, "/beaches/rincon?captureDate=2024-02-29");
  assert.deepEqual(r.backend, []);
});
test("actual /beaches invalid submission renders accessible errors and retains selection", async () => {
  const r = await renderBeaches({ beach: "rincon", captureDate: "2023-02-29" });
  assert.equal(r.redirect, null);
  assert.match(r.html, /role="alert"/);
  assert.match(r.html, /aria-invalid="true"/);
  assert.match(r.html, /<option value="rincon" selected=""/);
  assert.deepEqual(r.backend, []);
  const bad = await renderBeaches({ beach: "//evil.test", captureDate: "2024-02-29" });
  assert.equal(bad.redirect, null);
  assert.match(bad.html, /Choose a beach from the list/);
  assert.match(bad.html, /value="2024-02-29"/);
});
test("actual /beaches directory cards still link to each beach (HERO-2 preserved)", async () => {
  const { html } = await renderBeaches({});
  const links = hrefs(html);
  assert.ok(links.includes("/beaches/rincon"));
  assert.ok(links.includes("/beaches/trestles"));
});

// ---- removed active matching entrypoints -----------------------------------
test("actual /app home has no active find-footage matching entrypoint, keeps public beach search", async () => {
  const s = setup({ user: true });
  const html = renderToStaticMarkup(await s.load("src/app/app/page.tsx").default({ searchParams: Promise.resolve({}) }));
  assert.doesNotMatch(html, /href="\/onboarding\/find-footage/);
  assert.ok(hrefs(html).includes("/beaches"));
});
test("actual footage inbox empty state has no matching search CTA", () => {
  const s = setup();
  const List = s.load("src/components/footage-inbox.tsx").FootageInboxList;
  const html = renderToStaticMarkup(React.createElement(List, { result: { ok: true, items: [], matchingNote: "note" } }));
  assert.doesNotMatch(html, /\/onboarding\/find-footage/);
  assert.ok(hrefs(html).includes("/beaches"), "points to public beach/date search instead");
});

// ---- correction 1: REAL module graph of the anonymous entry ----------------
// Walks actual source imports (no stubs). Type-only imports are erased at
// runtime and skipped; everything else is followed transitively.
const FORBIDDEN = /^(@\/lib\/supabase(\/|$)|@supabase\/|@\/lib\/media\/delivery$|@\/lib\/auth(\/|$)|server-only$|next\/headers$|next\/server$)/;
function resolveLocal(spec: string, fromFile: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = resolve("src", spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(fromFile, "..", spec);
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const candidate = base + ext;
    if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate;
  }
  throw Error(`unresolved local import ${spec} from ${fromFile}`);
}
function runtimeSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const specs: string[] = [];
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly) continue;
      if (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((e: any) => e.isTypeOnly)) continue;
      specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
      specs.push(node.moduleSpecifier.text);
    }
  }
  const dynamic = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of readFileSync(file, "utf8").matchAll(dynamic)) specs.push(m[1]);
  return specs;
}
function moduleGraph(entry: string) {
  const seen = new Set<string>(), external = new Map<string, string>();
  const queue = [resolve(entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of runtimeSpecifiers(file)) {
      const local = resolveLocal(spec, file);
      if (local && !FORBIDDEN.test(spec)) queue.push(local);
      else external.set(spec, file);
      if (local && FORBIDDEN.test(spec)) external.set(spec, file);
    }
  }
  return { files: [...seen], external };
}
for (const entry of [searchLib, "src/lib/media/capture-date.ts", beachesPage]) {
  test(`real module graph of ${entry} never reaches Supabase/Auth/delivery/server-only`, () => {
    const { files, external } = moduleGraph(entry);
    const hits = [...external].filter(([spec]) => FORBIDDEN.test(spec));
    assert.deepEqual(hits, [], `forbidden runtime imports: ${JSON.stringify(hits)}`);
    assert.ok(!files.some((f) => /lib\/media\/(gallery|delivery)\.ts$|lib\/supabase\//.test(f)), `privileged module in graph: ${files.join(", ")}`);
  });
}
test("graph detector positive control: gallery.ts IS coupled to Supabase server + delivery", () => {
  const { external } = moduleGraph("src/lib/media/gallery.ts");
  assert.ok(external.has("@/lib/supabase/server"));
  assert.ok(external.has("@/lib/media/delivery"));
});
test("real evaluation with strict allowlist loader (no backend stubs exist at all)", () => {
  const allowed: Record<string, any> = {
    react: React, "react/jsx-runtime": require("react/jsx-runtime"),
    "next/link": { __esModule: true, default: ({ href, children }: any) => React.createElement("a", { href }, children) },
    "next/navigation": { redirect: (u: string) => { throw Error("REDIRECT:" + u); } },
  };
  const cache: Record<string, any> = {};
  const load = (file: string): any => {
    if (cache[file]) return cache[file].exports;
    const mod = { exports: {} as any }; cache[file] = mod;
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const req = (spec: string) => {
      if (spec in allowed) return allowed[spec];
      const local = !FORBIDDEN.test(spec) && resolveLocal(spec, file);
      if (!local) throw Error(`FORBIDDEN_RUNTIME_IMPORT:${spec}`);
      return load(local);
    };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: req, URLSearchParams, URL }, { filename: file, timeout: 1000 });
    return mod.exports;
  };
  const search = load(resolve(searchLib));
  assert.equal(search.resolvePublicBeachSearch({ beach: "rincon", captureDate: "2024-02-29" }).href, "/beaches/rincon?captureDate=2024-02-29");
  assert.equal(search.resolvePublicBeachSearch({ beach: "rincon", captureDate: "2023-02-29" }).kind, "form");
  assert.equal(typeof load(resolve(beachesPage)).default, "function");
  const date = load(resolve("src/lib/media/capture-date.ts"));
  assert.equal(date.isValidCaptureLocalDate("2024-02-29"), true);
  assert.equal(date.isValidCaptureLocalDate("2023-02-29"), false);
});
test("gallery.ts keeps exporting the identical validator for existing callers", () => {
  const s = setup();
  const gallery = s.load("src/lib/media/gallery.ts"), pure = s.load("src/lib/media/capture-date.ts");
  for (const v of ["2024-02-29", "2023-02-29", "0001-01-01", "9999-12-31", "2024-04-31", "x", null, ["2024-02-29"]])
    assert.equal(gallery.isValidCaptureLocalDate(v), pure.isValidCaptureLocalDate(v), JSON.stringify(v));
});
