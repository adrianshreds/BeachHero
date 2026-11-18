/* eslint-disable @typescript-eslint/no-explicit-any -- Dynamic actual-module VM boundary only. */
// HERO-50: beach-local filtering before pagination, two synthetic beaches.
// Capture facts are derived by the ACTUAL capture-time + beach-time code from
// instants near local midnight. The ACTUAL gallery loader and beach pages run
// against a strict read-only query evaluator: only select/eq/order/range exist
// (anything else throws), filters are exact typed equality, sorting is
// code-point (Postgres `date` and `uuid` order for these values), rows are
// projected to the selected columns, and the evaluator never filters on its own.
// Limit: this is not Postgres/PostgREST. No DB, network or service is used.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as beachTime from "../src/lib/auth/beach-time.ts";
import { parseCaptureFacts } from "../src/lib/media/capture-time.ts";

const require = createRequire(import.meta.url), ts = require("typescript");
const galleryPath = "src/lib/media/gallery.ts", beachPath = "src/app/beaches/[slug]/page.tsx", searchPath = "src/app/beaches/page.tsx";
const SELECTED = "2024-02-29";
// Synthetic beaches with different real IANA zones (the DB keeps one per beach).
const ZONES: Record<string, string> = { rincon: "America/Los_Angeles", trestles: "America/Costa_Rica" };

type Row = Record<string, unknown>;
let seq = 0;
function capture(beach: string, date: string, time: string, id?: string): Row {
  const facts = parseCaptureFacts({ captureLocalDate: date, captureTakenLocal: time, timeZone: ZONES[beach], beachTime: beachTime as any });
  assert.ok(facts.ok, `synthetic capture ${beach} ${date} ${time} must be valid`);
  seq += 1;
  return {
    id: id ?? `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    beach_slug: beach, beach_name: beach, media_type: "photo", photographer_display_name: "Synthetic photographer",
    capture_local_date: facts.captureLocalDate, capture_taken_at: facts.captureTakenAt,
    width_px: null, height_px: null, duration_seconds: null, storage_path: "NEVER-PROJECT",
  };
}
const utcDate = (row: Row) => String(row.capture_taken_at).slice(0, 10);

function strictClient(rows: Row[], log: any[][]) {
  return {
    auth: { getUser: async () => { throw Error("public_auth_forbidden"); } },
    from(table: string) {
      assert.equal(table, "media_public_gallery", "only the public gallery view may be read");
      const plan: any = { columns: null as string[] | null, eq: [] as [string, unknown][], order: [] as [string, boolean][], range: null as [number, number] | null };
      const api: any = {
        select(cols: string) { log.push(["select", cols]); plan.columns = cols.split(",").map((c) => c.trim()); return builder; },
        eq(key: string, value: unknown) { log.push(["eq", key, value]); plan.eq.push([key, value]); return builder; },
        order(key: string, cfg: { ascending: boolean }) { log.push(["order", key, cfg.ascending]); plan.order.push([key, cfg.ascending]); return builder; },
        range(a: number, b: number) { log.push(["range", a, b]); plan.range = [a, b]; return builder; },
        then(yes: any, no: any) { return Promise.resolve(run()).then(yes, no); },
      };
      const builder: any = new Proxy(api, { get(target, prop) {
        if (prop in target) return target[prop];
        throw Error(`unsupported query operation: ${String(prop)}`);
      } });
      function run() {
        let out = rows.filter((r) => plan.eq.every(([k, v]: [string, unknown]) => r[k] === v));
        out = [...out].sort((a, b) => {
          for (const [k, asc] of plan.order) { const x = String(a[k]), y = String(b[k]); if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1); }
          return 0;
        });
        if (plan.range) out = out.slice(plan.range[0], plan.range[1] + 1);
        return { data: out.map((r) => Object.fromEntries(plan.columns.map((c: string) => [c, r[c]]))), error: null };
      }
      return builder;
    },
  };
}

function setup(rows: Row[]) {
  const log: any[][] = [];
  const client = strictClient(rows, log);
  const loaded: Record<string, any> = {};
  const boundary: Record<string, any> = {
    "react/jsx-runtime": require("react/jsx-runtime"), react: React, "server-only": {},
    "next/link": { __esModule: true, default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children) },
    "next/navigation": { notFound: () => { throw Error("NOT_FOUND"); }, redirect: (url: string) => { throw Error("REDIRECT:" + url); } },
    "@/lib/supabase/server": { createClient: async () => client },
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
  return { load, log };
}

// Fixture: equal-time ties on the selected rincon day, a capture just after local
// midnight, and traps whose UTC date or beach differs from what is selected.
seq = 0;
const tiesLate = Array.from({ length: 6 }, () => capture("rincon", SELECTED, "23:59"));
const justAfterMidnight = capture("rincon", SELECTED, "00:00");
const expected = [...tiesLate, justAfterMidnight];
const trapPrevLocalDay = capture("rincon", "2024-02-28", "20:00"); // UTC 2024-02-29
const trapNextLocalDay = capture("rincon", "2024-03-01", "00:01");
const trapOtherBeach = capture("trestles", SELECTED, "23:59");
const trapOtherBeachUtc = capture("trestles", "2024-02-28", "19:30"); // UTC 2024-02-29
const newerRincon = Array.from({ length: 50 }, () => capture("rincon", "2025-01-01", "08:00"));
const fixture = [...newerRincon, trapOtherBeach, ...expected, trapPrevLocalDay, trapNextLocalDay, trapOtherBeachUtc];
const ids = (r: any) => Array.from(r.items, (i: any) => i.id as string);

test("fixture is discriminating: midnight captures differ from UTC dates and traps share the selected UTC day", () => {
  for (const row of tiesLate) { assert.equal(row.capture_local_date, SELECTED); assert.equal(utcDate(row), "2024-03-01"); }
  assert.equal(justAfterMidnight.capture_taken_at, "2024-02-29T08:00:00.000Z");
  assert.equal(utcDate(trapPrevLocalDay), SELECTED);
  assert.equal(trapPrevLocalDay.capture_local_date, "2024-02-28");
  assert.equal(utcDate(trapOtherBeachUtc), SELECTED);
  assert.equal(trapOtherBeach.capture_taken_at, "2024-03-01T05:59:00.000Z");
  assert.equal(new Set(tiesLate.map((r) => r.capture_taken_at)).size, 1, "all ties share one capture instant");
});

for (const [label, rows] of [["insertion order", fixture], ["reversed order", [...fixture].reverse()], ["interleaved order", fixture.filter((_, i) => i % 2).concat(fixture.filter((_, i) => !(i % 2)))]] as const) {
  test(`actual loader pages selected beach-local day disjointly and stably (${label})`, async () => {
    const s = setup(rows as Row[]);
    const list = s.load(galleryPath).listPublicGalleryForBeach;
    const pages = [];
    for (const offset of [0, 3, 6, 9]) {
      const r = await list("rincon", { captureLocalDate: SELECTED, limit: 3, offset });
      assert.equal(r.ok, true);
      for (const item of r.items) { assert.equal(item.beachSlug, "rincon"); assert.equal(item.captureLocalDate, SELECTED); }
      pages.push(ids(r));
    }
    assert.deepEqual(pages.map((p) => p.length), [3, 3, 1, 0]);
    const flat = pages.flat();
    assert.equal(new Set(flat).size, flat.length, "no duplicates across pages");
    assert.deepEqual([...flat].sort(), expected.map((r) => r.id as string).sort(), "no omissions, no traps");
    assert.deepEqual(flat, [...flat].sort(), "equal-date ties resolve by unique id");
    // Query plan per page: both filters, total order with unique tiebreaker, bounded range.
    const perPage = 6;
    assert.equal(s.log.length, perPage * 4);
    for (let p = 0; p < 4; p += 1) {
      const calls = s.log.slice(p * perPage, (p + 1) * perPage);
      assert.deepEqual(calls.filter((c) => c[0] === "eq"), [["eq", "beach_slug", "rincon"], ["eq", "capture_local_date", SELECTED]]);
      assert.deepEqual(calls.filter((c) => c[0] === "order"), [["order", "capture_local_date", false], ["order", "id", true]]);
      assert.deepEqual(calls.filter((c) => c[0] === "range"), [["range", p * 3, p * 3 + 2]]);
      assert.ok(!String(calls[0][1]).includes("storage_path") && !String(calls[0][1]).includes("capture_taken_at"));
    }
  });
}

test("actual loader on the other beach returns only its own local day, never the UTC-day neighbour", async () => {
  const r = await setup(fixture).load(galleryPath).listPublicGalleryForBeach("trestles", { captureLocalDate: SELECTED });
  assert.deepEqual(ids(r), [trapOtherBeach.id]);
  const prev = await setup(fixture).load(galleryPath).listPublicGalleryForBeach("trestles", { captureLocalDate: "2024-02-28" });
  assert.deepEqual(ids(prev), [trapOtherBeachUtc.id]);
});

test("actual beach page renders the selected local day behind 50 newer rows with date-preserving links", async () => {
  const s = setup(fixture);
  const html = renderToStaticMarkup(await s.load(beachPath).default({ params: Promise.resolve({ slug: "rincon" }), searchParams: Promise.resolve({ captureDate: SELECTED }) }));
  for (const row of expected) assert.ok(html.includes(`/beaches/rincon/media/${row.id}?captureDate=${SELECTED}`), `missing ${row.id}`);
  for (const row of [trapPrevLocalDay, trapNextLocalDay, trapOtherBeach, trapOtherBeachUtc, newerRincon[0]]) assert.ok(!html.includes(String(row.id)), `trap ${row.id} leaked`);
});

for (const captureDate of ["2024-02-30", "2025-02-29", "2100-02-29", "2024-06-31", "2024-13-01", "2024-00-10"]) {
  test(`impossible date ${captureDate} gives feedback without querying (beach page and search form)`, async () => {
    const s = setup(fixture);
    const html = renderToStaticMarkup(await s.load(beachPath).default({ params: Promise.resolve({ slug: "rincon" }), searchParams: Promise.resolve({ captureDate }) }));
    assert.match(html, /role="alert"/);
    assert.match(html, /valid capture date/);
    assert.equal(s.log.length, 0, "impossible date never broadens or reaches the query");
    const search = setup(fixture);
    const form = renderToStaticMarkup(await search.load(searchPath).default({ searchParams: Promise.resolve({ beach: "rincon", captureDate }) }));
    assert.ok(form.includes(search.load("src/lib/media/public-search.ts").DATE_ERROR), "search form shows date feedback");
    assert.equal(search.log.length, 0);
  });
}
