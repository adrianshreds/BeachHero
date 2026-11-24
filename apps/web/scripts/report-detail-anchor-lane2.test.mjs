// HERO-45 lane 2: report detail must never forward stored target_table text
// (arbitrary reporter input, may exceed 5 KB) into a PostgREST query string.
// Explicit mock client: these tests exercise the real loader/page source with a
// recorded fake Supabase client; SQL behavior is only checked as source text
// here and by the NOT-RUN fixture supabase/tests/report_detail_anchor_page.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

const ANCHOR = "11111111-1111-4111-8111-111111111111";
const TARGET = "22222222-2222-4222-8222-222222222222";
const HOSTILE = "médias 🌊 &,()\"'.*%:=?#/\\\n<script>x</script>" + "ü%,.".repeat(1600);
const rid = n => "33333333-3333-4333-8333-" + String(n).padStart(12, "0");

function harness({ authorized = true, anchorTable = HOSTILE, total = 1, reports = null, rpcError = null, rpcData, rpcThrows = false } = {}) {
  const calls = [];
  const anchor = { id: ANCHOR, target_table: anchorTable, target_id: TARGET, reason: "privacy", details: null,
    status: "open", created_at: "2026-11-13T00:00:00Z", updated_at: "2026-11-13T00:00:00Z" };
  function query(table) {
    const record = { table, filters: [], ins: [] }; calls.push(["from", record]);
    const q = {
      select() { return q; }, order() { return q; }, limit() { return q; }, gt(k, v) { record.filters.push([k, v]); return q; },
      eq(k, v) { record.filters.push([k, v]); return q; }, in(k, v) { record.ins.push([k, Array.from(v)]); return q; },
      async maybeSingle() {
        if (table === "moderation_reports") return { data: record.filters.every(([k, v]) => anchor[k] === v) ? anchor : null, error: null };
        return { data: null, error: null };
      },
      then(res, rej) {
        // Legacy full-target scan path: returns the anchor so a regression is observable.
        const first = !record.filters.some(([k]) => k === "id");
        return Promise.resolve({ data: table === "moderation_reports" && first ? [anchor] : [], error: null }).then(res, rej);
      },
    };
    return q;
  }
  const page = reports ?? [{ id: ANCHOR, reason: "privacy", details: null, status: "open", created_at: anchor.created_at, updated_at: anchor.updated_at }];
  const client = {
    from(t) { return query(t); },
    rpc: async (name, args) => {
      calls.push(["rpc", name, args]);
      if (name === "moderation_report_detail_page" && rpcThrows) throw Error("transport failed");
      if (name === "moderation_report_detail_page")
        return rpcError ? { data: null, error: rpcError }
          : { data: rpcData !== undefined ? rpcData : { total_reports: total, reports: page }, error: null };
      return { data: false, error: null };
    },
  };
  function load(file) {
    const exports = {};
    const code = ts.transpileModule(readFileSync(new URL("../src/" + file, import.meta.url), "utf8"), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    vm.runInNewContext(code, { exports, require(name) {
      if (name === "server-only") return {};
      if (name === "@/lib/auth/guards") return { requireRolesOrRedirect: async roles => {
        assert.deepEqual(Array.from(roles), ["moderator"]); calls.push(["guard"]); if (!authorized) throw Error("denied"); } };
      if (name === "@/lib/supabase/server") return { createClient: async () => { calls.push(["client"]); return client; } };
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name === "next/link") return { __esModule: true, default: "a" };
      if (name === "@/lib/media/report-queue") return load("lib/media/report-queue.ts");
      if (name === "@/components/state-panel") return load("components/state-panel.tsx");
      if (name === "@/components/mod/report-triage-form") return { ReportTriageForm: () => null };
      if (name === "@/components/mod/hide-media-form") return { HideMediaForm: () => null };
      if (name === "@/components/mod/secure-hidden-media-form") return { SecureHiddenMediaForm: () => null };
      if (name === "@/lib/media/hidden-media-storage") return { hiddenMediaStorageState: async () => "secured", secureHiddenMediaStorage: async () => ({ ok: true, moved: false }) };
      throw Error("Unexpected dependency " + name);
    } });
    return exports;
  }
  return { calls, api: () => load("lib/media/report-queue.ts"), page: () => load("app/mod/reports/[id]/page.tsx") };
}
const queryText = calls => JSON.stringify(calls.filter(c => c[0] === "from").map(c => c[1]));

test("hostile >5KB stored target_table never enters any query; detail uses bounded anchor RPC", async () => {
  assert.ok(Buffer.byteLength(HOSTILE) > 5000);
  const h = harness({ total: 3 });
  const result = await h.api().loadReportDetail(ANCHOR);
  assert.equal(result.ok, true);
  assert.doesNotMatch(queryText(h.calls), /ü%,\./, "stored target text forwarded in a PostgREST filter");
  const rpc = h.calls.find(c => c[0] === "rpc" && c[1] === "moderation_report_detail_page");
  assert.ok(rpc, "anchor-report RPC not used");
  assert.deepEqual({ ...rpc[2] }, { p_report_id: ANCHOR, p_after_report_id: null });
  assert.ok(JSON.stringify(rpc[2]).length < 120);
  assert.equal(result.totalReports, 3, "exact server count, not page length");
  assert.equal(result.targetTable, HOSTILE); assert.equal(result.targetId, TARGET);
  assert.deepEqual(Array.from(result.reports, r => r.id), [ANCHOR]);
});

test("request size is independent of stored target length", async () => {
  const sizes = [];
  for (const t of ["", "!", "profiles", HOSTILE, HOSTILE + HOSTILE]) {
    // Page rows must sort after the cursor (correction 1 ordering check).
    const h = harness({ anchorTable: t, reports: [{ id: rid(6), reason: "r", details: null, status: "open", created_at: "x", updated_at: "x" }] });
    assert.equal((await h.api().loadReportDetail(ANCHOR, rid(5))).ok, true);
    sizes.push(queryText(h.calls).length + JSON.stringify(h.calls.filter(c => c[0] === "rpc")).length);
    const rpc = h.calls.find(c => c[1] === "moderation_report_detail_page");
    assert.deepEqual({ ...rpc[2] }, { p_report_id: ANCHOR, p_after_report_id: rid(5) });
  }
  assert.equal(new Set(sizes).size, 1, "request bytes vary with target text: " + sizes);
});

test("21-row sentinel pages by report UUID; 20 displayed, cursor is last displayed id", async () => {
  const reports = Array.from({ length: 21 }, (_, i) => ({ id: rid(i + 1), reason: "r", details: null, status: "open", created_at: "x", updated_at: "x" }));
  const h = harness({ total: 45, reports });
  const result = await h.api().loadReportDetail(ANCHOR);
  assert.equal(result.reports.length, 20); assert.equal(result.nextCursor, rid(20)); assert.equal(result.totalReports, 45);
  const audit = h.calls.find(c => c[0] === "from" && c[1].table === "moderation_actions")[1];
  assert.deepEqual(audit.ins[0][1], reports.slice(0, 20).map(r => r.id));
  const exactly20 = harness({ total: 20, reports: reports.slice(0, 20) });
  assert.equal((await exactly20.api().loadReportDetail(ANCHOR)).nextCursor, null);
});

test("hostile target renders as escaped text with exact count", async () => {
  const h = harness({ anchorTable: "<img src=x onerror=alert(1)> 🌊", total: 7 });
  const html = renderToStaticMarkup(await h.page().default({ params: Promise.resolve({ id: ANCHOR }), searchParams: Promise.resolve({}) }));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; 🌊/); assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /7 reports in this scan/);
});

for (const [name, opts] of [
  ["foreign/non-moderator RPC denial", { rpcError: { code: "42501", message: "moderator authentication required" } }],
  ["unknown anchor", { rpcError: { code: "22023", message: "report not found" } }],
  ["malformed payload", { rpcData: { total_reports: "3", reports: [] } }],
  ["count below page", { rpcData: { total_reports: 0, reports: [{ id: ANCHOR }] } }],
  ["null payload", { rpcData: null }],
  ["transport exception", { rpcThrows: true }],
  ["non-uuid row id", { rpcData: { total_reports: 1, reports: [{ id: "x", reason: "r", status: "open" }] } }],
  ["oversized page", { rpcData: { total_reports: 30, reports: Array.from({ length: 22 }, (_, i) => ({ id: rid(i + 1), reason: "r", status: "open" })) } }],
]) test("fails closed: " + name, async () => {
  const h = harness(opts);
  const result = await h.api().loadReportDetail(ANCHOR);
  assert.equal(result.ok, false); assert.doesNotMatch(JSON.stringify(result), /moderator authentication|not found/);
});

test("non-moderator actor is stopped by the guard before any client/RPC", async () => {
  const h = harness({ authorized: false });
  await assert.rejects(() => h.api().loadReportDetail(ANCHOR), /denied/);
  assert.equal(h.calls.some(c => c[0] === "client" || c[0] === "rpc"), false);
});

test("malformed after cursor fails closed without an RPC", async () => {
  for (const after of ["zzz", ANCHOR + "x", "'; drop", "%27"]) {
    const h = harness();
    assert.equal((await h.api().loadReportDetail(ANCHOR, after)).ok, false);
    assert.equal(h.calls.some(c => c[0] === "rpc"), false);
  }
});

test("migration source: moderator-only invoker RPC keyed by report UUID only", () => {
  const sql = readFileSync(new URL("../../../supabase/migrations/20261115020200_report_detail_anchor_page.sql", import.meta.url), "utf8");
  const code = sql.replace(/--.*$/gm, "");
  assert.match(code, /create function public\.moderation_report_detail_page\(\s*p_report_id uuid,\s*p_after_report_id uuid default null\s*\)\s*returns jsonb/);
  assert.match(code, /security invoker/); assert.doesNotMatch(code, /security definer/);
  assert.match(code, /auth\.uid\(\) is null or not public\.is_moderator\(\)/);
  assert.match(code, /revoke all on function public\.moderation_report_detail_page\(uuid, uuid\) from public, anon/);
  assert.match(code, /md5\(r\.target_table\) = md5\(a\.target_table\)/);
  assert.match(code, /r\.target_table collate "C" = a\.target_table collate "C"/);
  assert.match(code, /limit 21/);
  assert.doesNotMatch(code, /\b(update|delete|insert)\b\s+(into\s+)?public\./i, "no lifecycle mutation");
  assert.doesNotMatch(code, /status\s+in|status\s*=/i, "no status filter hides reports");
});

// Correction 1: every row field the page consumes is validated fail-closed.
const good = (n, extra = {}) => ({ id: rid(n), reason: "privacy", details: null, status: "open",
  created_at: "2026-11-13T00:00:00Z", updated_at: "2026-11-13T00:00:00Z", ...extra });
const without = (r, key) => { const copy = { ...r }; delete copy[key]; return copy; };
test("malformed details from RPC: loader fails closed and page renders unavailable instead of crashing", async () => {
  const h = harness({ total: 1, reports: [good(1, { details: 42 })] });
  assert.equal((await h.api().loadReportDetail(ANCHOR)).ok, false);
  const html = renderToStaticMarkup(await h.page().default({ params: Promise.resolve({ id: ANCHOR }), searchParams: Promise.resolve({}) }));
  assert.match(html, /Reports unavailable/);
});
for (const [name, reports, after] of [
  ["dash-only id", [good(1, { id: "------------------------------------" })]],
  ["short id", [good(1, { id: rid(1).slice(0, 35) })]],
  ["uppercase id (no normalization)", [good(1, { id: rid(1).toUpperCase().replace("3333", "AAAA") })]],
  ["duplicate ids", [good(1), good(1)]],
  ["descending ids", [good(2), good(1)]],
  ["row not after cursor", [good(5)], rid(5)],
  ["details object", [good(1, { details: {} })]],
  ["details missing", [without(good(1), "details")]],
  ["created_at number", [good(1, { created_at: 1 })]],
  ["created_at null", [good(1, { created_at: null })]],
  ["updated_at missing", [without(good(1), "updated_at")]],
  ["reason null", [good(1, { reason: null })]],
  ["status number", [good(1, { status: 5 })]],
  ["null row", [null]],
]) test("row shape fails closed: " + name, async () => {
  const h = harness({ total: 99, reports });
  const result = await h.api().loadReportDetail(ANCHOR, after ?? "");
  assert.equal(result.ok, false); assert.equal(result.reports, undefined);
});
for (const after of ["------------------------------------", rid(1).slice(0, 35), "000020"])
  test("after cursor must be a complete UUID: " + after, async () => {
    const h = harness();
    assert.equal((await h.api().loadReportDetail(ANCHOR, after)).ok, false);
    assert.equal(h.calls.some(c => c[0] === "rpc"), false);
  });
test("legitimate nullable/string fields, large exact total and 21-row sentinel are accepted unchanged", async () => {
  const reports = Array.from({ length: 21 }, (_, i) => good(i + 6, i % 2 ? { details: "  spaced 🌊 ", reason: "<b>é</b>" } : {}));
  const h = harness({ total: 123456, reports });
  const result = await h.api().loadReportDetail(ANCHOR, rid(5));
  assert.equal(result.ok, true); assert.equal(result.totalReports, 123456);
  assert.equal(result.reports.length, 20); assert.equal(result.nextCursor, rid(25));
  assert.equal(result.reports[1].details, "  spaced 🌊 "); assert.equal(result.reports[0].details, null);
  assert.equal(result.reports[1].reason, "<b>é</b>");
});
