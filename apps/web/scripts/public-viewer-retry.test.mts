/* eslint-disable @typescript-eslint/no-explicit-any -- Dynamic actual-module VM and injected SDK boundary only. */
// HERO-73: the public viewer offers Try again only for a temporary lookup failure.
// The viewer page, gallery lookup, navigation and panels run from source; only the
// Supabase client, Next.js framework stubs and the report form are injected.
// Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url), ts = require("typescript");
const detailPath = "src/app/beaches/[slug]/media/[id]/page.tsx";
const ID = "11111111-1111-4111-8111-111111111111";
const PRIVATE = "PRIVATE_BACKEND_ERROR relation media_public_gallery storage_path";

type Mode = "ok" | "missing" | "query-error" | "client-throws";

function setup(mode: Mode, guest = true, navigationQuerySuffix = "") {
  const tables: string[] = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: guest ? null : { id: "00000000-0000-4000-8000-000000000002" } } }) },
    from: (table: string) => {
      tables.push(table);
      assert.equal(table, "media_public_gallery", "viewer reads only the public gallery view");
      const q: any = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => {
        if (mode === "query-error") return { data: null, error: { message: PRIVATE, code: "XX000" } };
        if (mode === "missing") return { data: null, error: null };
        return {
          data: { id: ID, beach_slug: "rincon", beach_name: "Rincon", media_type: "photo", photographer_display_name: "Synthetic photographer", capture_local_date: "2024-02-29", width_px: null, height_px: null, duration_seconds: null },
          error: null,
        };
      };
      return q;
    },
  };
  const loaded: Record<string, any> = {};
  const boundary: Record<string, any> = {
    "react/jsx-runtime": require("react/jsx-runtime"), react: React, "server-only": {},
    "next/link": { __esModule: true, default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children) },
    "next/navigation": { notFound: () => { throw Error("NOT_FOUND"); }, redirect: (url: string) => { throw Error("REDIRECT:" + url); } },
    "@/lib/supabase/server": { createClient: async () => { if (mode === "client-throws") throw Error(PRIVATE); return client; } },
    "@/lib/supabase/admin": { createAdminClient: () => { throw Error("privileged_client_forbidden"); } },
    "@/components/media-report-form": { MediaReportForm: () => React.createElement("p", null, "REPORT FORM") },
  };
  if (navigationQuerySuffix) {
    // Simulates a navigation helper that carries more context (for example a
    // gallery page) on every href: retry must still ignore it.
    boundary["@/lib/media/public-navigation"] = {
      publicMediaNavigation: (...args: unknown[]) => {
        const real = load("src/lib/media/public-navigation.ts").publicMediaNavigation(...args);
        const add = (href: string) => href + (href.includes("?") ? "&" : "?") + navigationQuerySuffix;
        return { beachHref: add(real.beachHref), detailHref: add(real.detailHref), reportHref: add(real.reportHref) };
      },
    };
  }
  function load(name: string): any {
    if (name in boundary) return boundary[name];
    if (name in loaded) return loaded[name];
    const path = name.startsWith("@/") ? "src/" + name.slice(2) : name;
    assert.ok(path.startsWith("src/") && !path.includes(".."), `unexpected module ${name}`);
    const file = resolve(path + (/\.tsx?$/.test(path) ? "" : existsSync(resolve(path + ".ts")) ? ".ts" : ".tsx"));
    const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: load, Date, Intl, URL, URLSearchParams, console }, { filename: file, timeout: 1000 });
    return (loaded[name] = mod.exports);
  }
  return { load, tables };
}

async function render(mode: Mode, searchParams: Record<string, unknown> = {}, guest = true, navigationQuerySuffix = "") {
  const s = setup(mode, guest, navigationQuerySuffix);
  const html = renderToStaticMarkup(await s.load(detailPath).default({ params: Promise.resolve({ slug: "rincon", id: ID }), searchParams: Promise.resolve(searchParams) }));
  return { html, tables: s.tables };
}

const decode = (v: string) => v.replaceAll("&amp;", "&");
function forms(html: string) {
  return [...html.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map(([, attrs, body]) => ({
    action: decode(/action="([^"]*)"/.exec(attrs)?.[1] ?? ""),
    method: /method="([^"]*)"/.exec(attrs)?.[1],
    hidden: [...body.matchAll(/<input([^>]*)\/?>/g)].map(([, a]) => [decode(/name="([^"]*)"/.exec(a)?.[1] ?? ""), decode(/value="([^"]*)"/.exec(a)?.[1] ?? ""), /type="hidden"/.test(a)] as const),
    button: /<button([^>]*)>([\s\S]*?)<\/button>/.exec(body),
  }));
}
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => decode(m[1]));

const failures: Mode[] = ["query-error", "client-throws"];
// The back link follows the navigation helper (which may carry gallery page
// context); retry never does. "helper" means: expect the helper's beachHref.
const contexts: { name: string; query: Record<string, unknown>; keep: [string, string][]; back: string | "helper" }[] = [
  { name: "no date", query: {}, keep: [], back: "/beaches/rincon" },
  { name: "valid date", query: { captureDate: "2024-02-29" }, keep: [["captureDate", "2024-02-29"]], back: "/beaches/rincon?captureDate=2024-02-29" },
  { name: "invalid date", query: { captureDate: "2023-02-29" }, keep: [], back: "/beaches/rincon" },
  { name: "repeated date", query: { captureDate: ["2024-02-29", "2024-03-01"] }, keep: [], back: "/beaches/rincon" },
  { name: "report and foreign parameters", query: { captureDate: "2024-02-29", report: "1", page: "abc", next: "//evil.test/", x: "1" }, keep: [["captureDate", "2024-02-29"]], back: "/beaches/rincon?captureDate=2024-02-29" },
  { name: "injected date", query: { captureDate: "2024-02-29&report=1" }, keep: [], back: "/beaches/rincon" },
  { name: "valid page=2", query: { captureDate: "2024-02-29", page: "2" }, keep: [["captureDate", "2024-02-29"]], back: "helper" },
  { name: "valid page=2 without date", query: { page: "2" }, keep: [], back: "helper" },
];

function expectedBack(ctx: (typeof contexts)[number]): string {
  if (ctx.back !== "helper") return ctx.back;
  const nav = setup("ok").load("src/lib/media/public-navigation.ts");
  return nav.publicMediaNavigation("rincon", ID, ctx.query.captureDate, ctx.query.page).beachHref;
}

for (const mode of failures) {
  for (const ctx of contexts) {
    test(`temporary failure (${mode}), ${ctx.name}: one native GET Try again for the same media`, async () => {
      const { html } = await render(mode, ctx.query);
      assert.match(html, /<h1[^>]*>Media unavailable<\/h1>/);
      assert.match(html, /Media could not be loaded\./);
      assert.match(html, /role="alert"/);
      const all = forms(html);
      assert.equal(all.length, 1, "exactly one retry form");
      const [form] = all;
      assert.equal(form.action, `/beaches/rincon/media/${ID}`, "retries the same beach and media id, path only");
      assert.equal(form.method, "get", "native GET, works without JavaScript");
      assert.ok(form.hidden.every(([, , hidden]) => hidden), "only hidden context fields");
      assert.deepEqual(form.hidden.map(([n, v]) => [n, v]), ctx.keep, "keeps only a valid captureDate");
      assert.ok(form.button, "retry button present");
      assert.match(form.button![1], /type="submit"/);
      assert.equal(form.button![2].trim(), "Try again", "accessible name is the visible label");
      assert.doesNotMatch(html, /report=1|evil\.test|page=abc/, "drops report and foreign parameters");
      assert.ok(!form.hidden.some(([n]) => n === "page") && !form.action.includes("page="), "retry never carries a gallery page");
      assert.equal((html.match(/Try again/g) ?? []).length, 1);
    });
  }
  test(`temporary failure (${mode}): back link keeps its name and context, backend detail stays private`, async () => {
    for (const ctx of contexts) {
      const { html } = await render(mode, ctx.query);
      const links = hrefs(html);
      assert.ok(links.length > 0 && links.every((href) => href === expectedBack(ctx)), "back-to-beach links carry valid context only");
      assert.match(html, /<a href="[^"]*"[^>]*>← <!-- -->Rincon<\/a>|<a href="[^"]*"[^>]*>← Rincon<\/a>/, "back link accessible name unchanged");
      assert.doesNotMatch(html, /PRIVATE_BACKEND_ERROR|storage_path|XX000|relation/);
    }
  });
}

test("permanent unavailability shows no retry control", async () => {
  for (const ctx of contexts) {
    const { html } = await render("missing", ctx.query);
    assert.match(html, /<h1[^>]*>Media unavailable<\/h1>/);
    assert.match(html, /This media is not publicly available\./);
    assert.doesNotMatch(html, /Try again|<form|<button/);
    const links = hrefs(html);
    assert.ok(links.length > 0 && links.every((href) => href === expectedBack(ctx)));
  }
});

test("retry ignores page and any other context the navigation helper adds", async () => {
  for (const mode of failures) {
    for (const [query, keep] of [
      [{ captureDate: "2024-02-29", page: "2" }, [["captureDate", "2024-02-29"]]],
      [{ page: "2" }, []],
      [{ captureDate: "2023-02-29", page: "2" }, []],
    ] as [Record<string, unknown>, [string, string][]][]) {
      const { html } = await render(mode, query, true, "page=2&report=1&x=1");
      const all = forms(html);
      assert.equal(all.length, 1, mode);
      assert.equal(all[0].action, `/beaches/rincon/media/${ID}`, "path only, no helper query");
      assert.deepEqual(all[0].hidden.map(([n, v]) => [n, v]), keep, "only a validated captureDate survives");
      const links = hrefs(html);
      assert.ok(links.length > 0 && links.every((href) => href.includes("page=2")), "back link still follows the helper's page context");
    }
  }
});

test("published media shows no retry control for guests or signed-in visitors", async () => {
  for (const guest of [true, false]) {
    const { html } = await render("ok", { captureDate: "2024-02-29" }, guest);
    assert.match(html, /Photo credit:/);
    assert.doesNotMatch(html, /Try again|Media unavailable|<form|<button/);
  }
});

test("gallery lookup result shape is unchanged; only temporary failures are retryable", async () => {
  const expectations: [Mode, string, boolean][] = [["query-error", "Media could not be loaded.", true], ["client-throws", "Media could not be loaded.", true], ["missing", "This media is not publicly available.", false]];
  for (const [mode, message, retryable] of expectations) {
    const s = setup(mode);
    const result = await s.load("src/lib/media/gallery.ts").getPublicGalleryItem(ID);
    assert.deepEqual({ ...result }, { ok: false, message }, mode);
    assert.equal(s.load("src/lib/media/public-media-failure.ts").isRetryablePublicMediaFailure(result), retryable, mode);
  }
  const s = setup("ok");
  const ok = await s.load("src/lib/media/gallery.ts").getPublicGalleryItem(ID);
  assert.equal(ok.ok, true);
  assert.equal(s.load("src/lib/media/public-media-failure.ts").isRetryablePublicMediaFailure(ok), false);
});
