/* eslint-disable @typescript-eslint/no-explicit-any -- isolated actual-module VM boundary */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const id = "11111111-1111-4111-8111-111111111111";
const retired = { ok: false, message: "Identity claims have been retired." };
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

function harness(studio = false) {
  const calls: string[] = [];
  const cache = new Map<string, any>();
  const deny = (name: string) => (..._args: any[]) => {
    void _args;
    calls.push(name);
    throw new Error(`Forbidden acquisition: ${name}`);
  };
  function load(relative: string): any {
    const filename = path.resolve(root, relative);
    if (cache.has(filename)) return cache.get(filename);
    const source = readFileSync(filename, "utf8");
    const sandboxModule = { exports: {} as any };
    cache.set(filename, sandboxModule.exports);
    const localRequire = (name: string): any => {
      if (name === "server-only") return {};
      if (name === "next/cache") return { revalidatePath: deny("cache") };
      if (name === "next/navigation") return { redirect: deny("redirect"), notFound: deny("notFound") };
      if (name === "next/link") return { __esModule: true, default: "a" };
      if (name === "@/lib/supabase/admin") return { createAdminClient: deny("admin") };
      if (name === "@/lib/media/claim-delivery") return { loadClaimReviewContent: deny("review-loader") };
      if (name === "@/lib/supabase/server") return {
        createClient: studio ? async () => ({ auth: { getUser: async () => ({ data: { user: { id } } }) } }) : deny("client/auth/query/rpc/storage"),
      };
      if (studio && name === "@/lib/auth/profile") return { fetchUserRoles: async () => ["photographer", "surfer"] };
      if (studio && name === "@/lib/beachhero/rankings") return { getOwnBeachHeroPoints: deny("own-points"), getBeachHeroBoard: deny("board") };
      if (name.startsWith("react")) return require(name);
      if (name.startsWith("@/") || name.startsWith(".")) {
        const base = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : path.resolve(path.dirname(filename), name);
        const resolved = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate));
        assert.ok(resolved, `Unresolved actual module: ${name}`);
        return load(path.relative(root, resolved));
      }
      throw new Error(`Unexpected dependency: ${name}`);
    };
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    }, fileName: filename }).outputText;
    vm.runInNewContext(compiled, {
      module: sandboxModule, exports: sandboxModule.exports, require: localRequire,
      Response, Request, Headers, FormData, URL, console,
      fetch: deny("fetch"),
    }, { filename });
    cache.set(filename, sandboxModule.exports);
    return sandboxModule.exports;
  }
  return { load, calls };
}

for (const action of ["requestIdentityClaimAction", "transitionIdentityClaimAction"]) {
  for (const kind of ["valid", "malformed", "hostile"]) {
    test(`${action}: ${kind} stale input retires without acquisition or redirect`, async () => {
      const h = harness();
      const actions = h.load("src/app/actions/identity-claims.ts");
      const form = new FormData();
      if (kind === "valid") {
        for (const [key, value] of Object.entries({ candidate_id: id, claim_id: id, action: "approve", note: "Synthetic", verification_method: "recognized_details", independent_verification: "on" })) form.set(key, value);
      }
      const input = kind === "hostile" ? new Proxy(form, { get() { throw new Error("Must not read stale input"); } }) : form;
      assert.deepEqual(json(await actions[action](null, input)), retired);
      assert.deepEqual(h.calls, []);
    });
  }
}
for (const role of ["surfer", "photographer", "moderator", "invalid"]) {
  test(`list/detail ${role}: no identity/history/preview/data acquisition`, async () => {
    const h = harness();
    const claims = h.load("src/lib/claims.ts");
    assert.deepEqual(json(await claims.listClaims(role)), retired);
    for (const key of [id, "invalid", "", null]) {
      assert.deepEqual(json(await claims.getClaim(key, role)), retired);
    }
    assert.deepEqual(h.calls, []);
  });
}
for (const key of [id, "invalid", ""]) {
  test(`claim review denies ${key || "empty"} without admin or Storage`, async () => {
    const h = harness();
    const result = await h.load("src/lib/media/claim-delivery.ts").loadClaimReviewContent(key);
    assert.equal(result.ok, false);
    assert.match(result.message, /retired|unavailable/i);
    assert.ok(!("bytes" in result) && !("previewUrl" in result));
    assert.deepEqual(h.calls, []);
  });
}
for (const method of ["GET", "HEAD"]) {
  for (const key of [id, "malformed", ""]) {
    test(`${method} ${key || "empty"}: 410 private no-store/nosniff, no bytes or identifier`, async () => {
      const h = harness();
      const route = h.load("src/app/api/claims/[id]/content/route.ts");
      const response = await route[method](new Request(`http://offline.invalid/api/claims/${key}/content`, { method }), { params: Promise.resolve({ id: key }) });
      assert.equal(response.status, 410);
      assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(await response.text(), "");
      assert.equal(response.headers.get("location"), null);
      assert.deepEqual(h.calls, []);
    });
  }
  test(`${method}: does not inspect params or call the review loader`, async () => {
    const h = harness();
    const route = h.load("src/app/api/claims/[id]/content/route.ts");
    const context = new Proxy({}, { get() { throw new Error("Params must not be read"); } });
    assert.equal((await route[method](undefined, context)).status, 410);
    assert.deepEqual(h.calls, []);
  });
}
test("board and own-points retain failure unions without historical scoring reads", async () => {
  const h = harness();
  const ranking = h.load("src/lib/beachhero/rankings.ts");
  for (const opts of [{}, { month: "2026-11" }, { month: "invalid" }]) {
    const result = await ranking.getBeachHeroBoard(opts);
    assert.equal(result.ok, false);
    assert.match(result.message, /retired|unavailable/i);
    assert.deepEqual(Object.keys(result).sort(), ["message", "ok"]);
  }
  const own = await ranking.getOwnBeachHeroPoints();
  assert.equal(own.ok, false);
  assert.match(own.message, /retired|unavailable/i);
  assert.deepEqual(Object.keys(own).sort(), ["message", "ok"]);
  assert.deepEqual(h.calls, []);
});
test("rankings page renders neutral unavailable state, no board or replacement", async () => {
  const h = harness(true);
  const markup = renderToStaticMarkup(await h.load("src/app/rankings/beachhero/page.tsx").default({ searchParams: Promise.resolve({ month: "2026-11" }) }));
  assert.match(markup, /unavailable|retired/i);
  assert.doesNotMatch(markup, /<table|Previous winners|independent.verification|One point|name="month"|coming soon|replacement/i);
  assert.deepEqual(h.calls, []);
});
test("Studio preserves uploads/security/public browse but never fetches/promotes points", async () => {
  const h = harness(true);
  const markup = renderToStaticMarkup(await h.load("src/app/studio/page.tsx").default());
  assert.match(markup, /Upload media/);
  assert.match(markup, /\/studio\/media/);
  assert.match(markup, /\/settings\/security/);
  assert.match(markup, /href="\/beaches"/);
  assert.doesNotMatch(markup, /Switch to surfer home/);
  assert.doesNotMatch(markup, /own-beachhero-points|Your BeachHero points|verified surfer|verify a surfer claim|\/rankings\/beachhero/);
  assert.deepEqual(h.calls, []);
});
test("generic UUID and shared month/pure compatibility remain", () => {
  const h = harness();
  assert.equal(h.load("src/lib/claims.ts").UUID_PATTERN.test(id), true);
  assert.equal(h.load("src/lib/claims.ts").UUID_PATTERN.test("bad"), false);
  const rank = h.load("src/lib/beachhero/rankings.ts");
  assert.equal(rank.shiftMonth("2026-12-01", 1), "2027-01-01");
  assert.equal(typeof rank.selectOwnActiveBeachHeroPoints, "function");
  assert.deepEqual(h.calls, []);
});
