/* eslint-disable @typescript-eslint/no-explicit-any -- actual-module VM test boundary */
// Executable production-route regressions for legacy bookmarks to retired
// claims/sessions/rankings surfaces: the actual proxy, auth callback, auth
// actions and sign-in pages, with only framework/Supabase boundaries mocked.
// A retired URL may land on its intentional unavailable/notFound page (covered
// by session-retirement and claims-navigation-retirement); it must never be
// re-enabled, widen a role gate, leave the origin, or reach retired mutations.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { prerenderToNodeStream } from "react-dom/static";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");
const id = "11111111-1111-4111-8111-111111111111";
// Exact approved origin. Next's NextURL serializes loopback request hosts as
// "localhost", so requests are issued on that exact origin and every Location
// must match it byte-for-byte in scheme, hostname and port (no alias allowlist).
const origin = "http://localhost:3000";
const RETIRED_IMPORT = /sessions|claims|surfhero|beachhero\/rankings|supabase\/admin|discovery/;

type Role = "surfer" | "photographer" | "moderator";
type Opts = { user?: boolean; roles?: Role[]; sessionThrows?: boolean; authError?: boolean };

function harness(opts: Opts = {}) {
  const calls: string[] = [];
  const cache = new Map<string, any>();
  const forbid = (name: string) => (...args: any[]) => {
    void args;
    calls.push(`forbidden:${name}`);
    throw new Error(`Forbidden: ${name}`);
  };
  const user = opts.user === false ? null : { id, email: "synthetic@example.invalid", user_metadata: {} };
  const client: any = {
    from(table: string) {
      calls.push(`from:${table}`);
      if (table !== "user_roles") return forbid(`table:${table}`)();
      const q: any = {
        select(cols: string) { calls.push(`select:${cols}`); return q; },
        eq(col: string, value: string) {
          assert.equal(col, "user_id");
          assert.equal(value, id);
          return Promise.resolve({ data: (opts.roles ?? []).map((role) => ({ role })), error: null });
        },
      };
      for (const m of ["insert", "update", "upsert", "delete"]) q[m] = forbid(`user_roles.${m}`);
      return q;
    },
    rpc: forbid("rpc"),
    storage: new Proxy({}, { get: () => forbid("storage") }),
    auth: {
      getUser: async () => ({ data: { user } }),
      exchangeCodeForSession: async (code: string) => { calls.push(`exchange:${code}`); return { error: opts.authError ? { message: "bad" } : null }; },
      verifyOtp: async () => { calls.push("verifyOtp"); return opts.authError ? { data: { user: null }, error: { message: "invalid" } } : { data: { user }, error: null }; },
      signInWithPassword: async () => { calls.push("signInWithPassword"); return opts.authError ? { data: { user: null }, error: { message: "invalid" } } : { data: { user }, error: null }; },
      signInWithOtp: async () => { calls.push("signInWithOtp"); return { error: null }; },
      updateUser: forbid("auth.updateUser"),
      signOut: forbid("auth.signOut"),
    },
  };
  const sessionResponse = { marker: "supabaseResponse" };
  function load(relative: string): any {
    const filename = path.resolve(root, relative);
    if (cache.has(filename)) return cache.get(filename);
    const mod = { exports: {} as any };
    cache.set(filename, mod.exports);
    const localRequire = (name: string): any => {
      if (name === "server-only") return {};
      if (name === "next/server") return require("next/server");
      if (name === "next/link") return { __esModule: true, default: "a" };
      if (name === "next/cache") return { revalidatePath: (p: string, t?: string) => { calls.push(`revalidate:${p}:${t ?? ""}`); } };
      if (name === "next/navigation") return { redirect: forbid("redirect"), notFound: forbid("notFound") };
      if (name === "@/lib/supabase/middleware") return { updateSession: async (request: any) => {
        calls.push(`updateSession:${request.nextUrl.pathname}`);
        if (opts.sessionThrows) throw new Error("synthetic session refresh failure");
        return { user, supabase: client, supabaseResponse: sessionResponse };
      } };
      if (name === "@/lib/supabase/server") return { createClient: async () => { calls.push("createClient"); return client; } };
      // Client component boundary: render the real children inside a form.
      if (name === "@/components/auth-form") return { AuthForm: ({ children, submitLabel }: any) =>
        require("react").createElement("form", null, children, require("react").createElement("button", null, submitLabel)) };
      if (RETIRED_IMPORT.test(name)) return forbid(`import:${name}`)();
      if (name.startsWith("react")) return require(name);
      if (name.startsWith("@/") || name.startsWith(".")) {
        const base = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : path.resolve(path.dirname(filename), name);
        const resolved = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate) && !candidate.endsWith(path.sep));
        assert.ok(resolved, `Missing actual module ${name}`);
        return load(path.relative(root, resolved));
      }
      throw new Error(`Unexpected dependency ${name}`);
    };
    const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { fileName: filename, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require: localRequire, console, URL, Request, Response, Headers, FormData, fetch: forbid("fetch") }, { filename });
    cache.set(filename, mod.exports);
    return mod.exports;
  }
  return { load, calls, sessionResponse };
}

const nonSelect = (calls: string[]) => calls.filter((c) => !/^(updateSession:|from:user_roles$|select:role$|createClient$|exchange:|verifyOtp$|signInWithPassword$|signInWithOtp$|revalidate:\/:layout$)/.test(c));

// Legacy bookmarks: protected retired pages, with hostile query/next payloads.
const RETIRED_PROTECTED = [
  "/app/sessions", "/app/sessions/new", `/app/sessions/${id}`, "/app/claims", `/app/claims/${id}`,
  "/studio/claims", `/studio/claims/${id}`, "/mod/sessions", `/mod/sessions/${id}`, "/mod/disputes", `/mod/disputes/${id}`,
];
const HOSTILE_QUERIES = [
  "", "?next=https://evil.example/phish", "?next=//evil.example", "?next=/%2F%2Fevil.example",
  `?redirect_to=https://evil.example&id=${id}`, "?month=2026-11&next=javascript:alert(1)",
];
const OPEN_REDIRECTS = [
  "//evil.example", "https://evil.example/x", "/\\evil.example", "/%2F%2Fevil.example", "/@evil.example",
  "javascript:alert(1)", "\\\\evil.example", "app/sessions", "",
];

function assertSameOrigin(location: string | null) {
  assert.ok(location, "missing Location");
  const url = new URL(location!);
  assert.equal(url.origin, new URL(origin).origin, `left exact origin: ${location}`);
  assert.equal(url.username + url.password, "");
  return url;
}

test("assertSameOrigin rejects scheme change and same-port other loopback hostname", () => {
  assert.equal(assertSameOrigin(`${origin}/sign-in`).pathname, "/sign-in");
  const accepted: string[] = [];
  for (const location of ["https://localhost:3000/sign-in", "http://127.0.0.1:3000/sign-in", "http://[::1]:3000/sign-in", "http://localhost:3001/sign-in", "http://user:pw@localhost:3000/sign-in", null]) {
    try { assertSameOrigin(location); accepted.push(String(location)); } catch (error) { assert.ok(error instanceof assert.AssertionError, String(location)); }
  }
  assert.deepEqual(accepted, []);
});

for (const pathname of RETIRED_PROTECTED) {
  test(`proxy anonymous legacy bookmark ${pathname}: same-origin sign-in, next=path only, queries dropped`, async () => {
    for (const query of HOSTILE_QUERIES) {
      const h = harness({ user: false });
      const response = await h.load("src/proxy.ts").proxy(new NextRequest(`${origin}${pathname}${query}`));
      assert.equal(response.status, 307, query);
      const url = assertSameOrigin(response.headers.get("location"));
      assert.equal(url.pathname, "/sign-in");
      assert.deepEqual([...url.searchParams], [["next", pathname]], query);
      assert.equal(h.load("src/lib/auth/safe-redirect.ts").safeRedirectPath(url.searchParams.get("next")), pathname);
      assert.deepEqual(h.calls, [`updateSession:${pathname}`], "anonymous must not read roles or data");
    }
  });
}

for (const [label, roles, expectations] of [
  // Single normal account (no role rows): never escalated into /app or /mod.
  ["roleless normal account", [], { "/app/sessions": "/onboarding/role", [`/app/claims/${id}`]: "/onboarding/role", "/mod/sessions": "/onboarding/role", [`/mod/disputes/${id}`]: "/onboarding/role", "/studio/claims": "allow" }],
  ["photographer", ["photographer"], { "/app/sessions/new": "/onboarding/role?error=wrong-role", "/mod/disputes": "/onboarding/role?error=wrong-role", [`/mod/sessions/${id}`]: "/onboarding/role?error=wrong-role", [`/studio/claims/${id}`]: "allow" }],
  ["surfer", ["surfer"], { "/mod/disputes": "/onboarding/role?error=wrong-role", "/mod/sessions": "/onboarding/role?error=wrong-role", [`/app/sessions/${id}`]: "allow", "/app/claims": "allow" }],
  ["moderator", ["moderator"], { "/mod/sessions": "allow", [`/mod/disputes/${id}`]: "allow", "/app/sessions": "allow" }],
] as const) {
  test(`proxy ${label}: retired bookmarks keep existing gates, read-only role lookup, hostile next ignored`, async () => {
    for (const [pathname, expected] of Object.entries(expectations)) {
      const h = harness({ roles: [...roles] as Role[] });
      const response = await h.load("src/proxy.ts").proxy(new NextRequest(`${origin}${pathname}?next=https://evil.example&roles=moderator`));
      if (expected === "allow") {
        // Gate allows; the page itself renders unavailable/notFound with no data.
        assert.equal(response, h.sessionResponse, pathname);
      } else {
        assert.equal(response.status, 307, pathname);
        const url = assertSameOrigin(response.headers.get("location"));
        assert.equal(`${url.pathname}${url.search}`, expected, pathname);
      }
      assert.deepEqual(h.calls, [`updateSession:${pathname}`, "from:user_roles", "select:role"], pathname);
    }
  });
}

test("proxy public retired rankings: pass-through without role reads or redirect", async () => {
  for (const pathname of ["/rankings", "/rankings/surfhero", "/rankings/beachhero"]) {
    for (const query of ["", "?month=2026-11", "?next=https://evil.example"]) {
      for (const signedIn of [false, true]) {
        const h = harness({ user: signedIn, roles: ["surfer"] });
        const response = await h.load("src/proxy.ts").proxy(new NextRequest(`${origin}${pathname}${query}`));
        assert.equal(response, h.sessionResponse);
        assert.deepEqual(h.calls, [`updateSession:${pathname}`]);
      }
    }
  }
});

// Scope: this proves only that the fallback denies, stays on the exact origin
// and replaces a hostile `next` with the bookmarked path. The production
// fallback clones the request URL and does NOT clear other query parameters
// (they are retained on /sign-in); that is not asserted or sanitized here.
test("proxy session-refresh failure on retired bookmarks: denial and next replacement only", async () => {
  for (const pathname of RETIRED_PROTECTED) {
    const h = harness({ sessionThrows: true });
    const response = await h.load("src/proxy.ts").proxy(new NextRequest(`${origin}${pathname}?next=https://evil.example`));
    assert.equal(response.status, 307);
    const url = assertSameOrigin(response.headers.get("location"));
    assert.equal(url.pathname, "/sign-in");
    assert.deepEqual(url.searchParams.getAll("next"), [pathname]);
    assert.deepEqual(h.calls, [`updateSession:${pathname}`]);
  }
});

test("auth callback: retired next lands on its own same-origin path; open redirects fall back", async () => {
  const retired = ["/app/sessions", `/app/claims/${id}`, "/rankings/surfhero", "/mod/disputes"];
  for (const next of [...retired, ...OPEN_REDIRECTS]) {
    const h = harness();
    const response = await h.load("src/app/auth/callback/route.ts").GET(new Request(`${origin}/auth/callback?code=synthetic&next=${encodeURIComponent(next)}`));
    const url = assertSameOrigin(response.headers.get("location"));
    assert.equal(url.pathname, retired.includes(next) ? next : "/settings/security", next);
    assert.deepEqual(h.calls, ["createClient", "exchange:synthetic"]);
  }
  for (const [query, opts] of [["?next=/app/sessions", {}], ["?code=bad&next=/app/claims", { authError: true }]] as const) {
    const h = harness(opts);
    const response = await h.load("src/app/auth/callback/route.ts").GET(new Request(`${origin}/auth/callback${query}`));
    const url = assertSameOrigin(response.headers.get("location"));
    assert.equal(`${url.pathname}${url.search}`, "/sign-in?error=auth-callback");
    assert.deepEqual(nonSelect(h.calls), []);
  }
});

const AUTH_MATRIX: Array<[Role[], string, string]> = [
  [[], "/app/sessions", "/studio"],
  [[], `/app/claims/${id}`, "/studio"],
  [[], "/mod/disputes", "/studio"],
  [["photographer"], "/mod/sessions", "/studio"],
  [["photographer"], `/app/sessions/${id}`, "/studio"],
  [["photographer"], "/studio/claims", "/studio/claims"],
  [["surfer"], `/app/claims/${id}`, `/app/claims/${id}`],
  [["surfer"], "/mod/disputes", "/app"],
  [["moderator"], `/mod/disputes/${id}`, `/mod/disputes/${id}`],
  [["moderator"], "/rankings/beachhero", "/rankings/beachhero"],
  ...OPEN_REDIRECTS.map((next): [Role[], string, string] => [["surfer"], next, "/app"]),
];
for (const action of ["verifyEmailOtpAction", "signInWithPasswordAction"] as const) {
  test(`${action}: legacy next never escalates roles, leaves origin, or mutates`, async () => {
    for (const [roles, next, expected] of AUTH_MATRIX) {
      const h = harness({ roles });
      const form = new FormData();
      form.set("email", "Synthetic@Example.invalid");
      form.set(action === "verifyEmailOtpAction" ? "token" : "password", action === "verifyEmailOtpAction" ? "123456" : "synthetic-password-1");
      form.set("next", next);
      const result = await h.load("src/app/actions/auth.ts")[action](null, form);
      assert.deepEqual({ ...result }, { ok: true, redirectTo: expected }, `${roles}:${next}`);
      assert.deepEqual(nonSelect(h.calls), [], `${roles}:${next}`);
      // One read when the safe next is allowed; a second for the home fallback.
      assert.equal(h.calls.filter((c) => c === "select:role").length, expected === next ? 1 : 2, `${roles}:${next}`);
    }
  });
  test(`${action}: failed credential reads no roles and returns no redirect`, async () => {
    const h = harness({ authError: true, roles: ["moderator"] });
    const form = new FormData();
    form.set("email", "synthetic@example.invalid");
    form.set(action === "verifyEmailOtpAction" ? "token" : "password", "123456");
    form.set("next", "/mod/disputes");
    const result = await h.load("src/app/actions/auth.ts")[action](null, form);
    assert.equal(result.ok, false);
    assert.equal(result.redirectTo, undefined);
    assert.ok(!h.calls.some((c) => c.startsWith("from:")));
  });
}

test("sendEmailOtpAction: retired next is carried as same-origin path; hostile next is dropped", async () => {
  for (const next of ["/app/sessions", `/app/claims/${id}`, ...OPEN_REDIRECTS]) {
    const h = harness();
    const form = new FormData();
    form.set("email", "synthetic@example.invalid");
    form.set("next", next);
    const result = await h.load("src/app/actions/auth.ts").sendEmailOtpAction(null, form);
    assert.equal(result.ok, true);
    const url = new URL(result.redirectTo, "http://beachhero.local");
    assert.equal(url.origin, "http://beachhero.local");
    assert.equal(url.pathname, "/sign-in/verify");
    assert.equal(url.searchParams.get("next"), next.startsWith("/app/") ? next : null, next);
    assert.deepEqual(nonSelect(h.calls), []);
    assert.ok(!h.calls.some((c) => c.startsWith("from:")));
  }
});

// Sign-in pages stream their URL-dependent content below Suspense, so render to
// completion (all boundaries resolved) before inspecting forms and links.
async function renderComplete(element: any): Promise<string> {
  const { prelude } = await prerenderToNodeStream(element);
  let html = "";
  for await (const chunk of prelude) html += chunk.toString();
  return html;
}

// HERO-45: the sign-in shell must not read searchParams. With a URL promise
// that never settles, the heading and Suspense fallback still render
// synchronously and no query-dependent form or link leaks into the shell.
for (const [page, heading] of [["src/app/sign-in/page.tsx", "Sign in to BeachHero"], ["src/app/sign-in/verify/page.tsx", "Enter your code"]] as const) {
  test(`${page}: shell renders without awaiting searchParams`, () => {
    const h = harness();
    let read = false;
    const pending = new Promise(() => {});
    const searchParams = new Proxy(pending, { get(target, key) { if (key === "then") read = true; const v = Reflect.get(target, key); return typeof v === "function" ? v.bind(target) : v; } });
    const element = h.load(page).default({ searchParams });
    assert.equal(typeof element?.then, "undefined", "page component must not be async");
    assert.equal(read, false, "page shell must not await searchParams");
    const html = renderToStaticMarkup(element);
    assert.match(html, new RegExp(`<h1[^>]*>${heading}</h1>`));
    assert.match(html, /aria-busy="true"/);
    assert.doesNotMatch(html, /<form|name="next"|href=/);
    assert.deepEqual(h.calls, []);
  });
}

for (const [page, extra] of [["src/app/sign-in/page.tsx", {}], ["src/app/sign-in/page.tsx", { mode: "password" }], ["src/app/sign-in/verify/page.tsx", { email: "synthetic@example.invalid" }]] as const) {
  test(`${page} ${JSON.stringify(extra)}: legacy next round-trips only when safe`, async () => {
    for (const next of [`/app/claims/${id}`, "/mod/sessions", ...OPEN_REDIRECTS]) {
      const h = harness();
      const html = await renderComplete(h.load(page).default({ searchParams: Promise.resolve({ ...extra, next }) }));
      assert.doesNotMatch(html, /aria-busy="true"/, "Suspense content must resolve");
      const safe = next.startsWith("/app/") || next.startsWith("/mod/");
      const hidden = [...html.matchAll(/name="next" value="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
      const forms = page.includes("verify") ? 2 : 1; // verify also has the resend form
      assert.deepEqual(hidden, safe ? Array(forms).fill(next) : [], next);
      for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
        const url = new URL(href.replace(/&amp;/g, "&"), "http://beachhero.local");
        assert.equal(url.origin, "http://beachhero.local", href);
        assert.equal(url.searchParams.get("next"), safe && url.pathname.startsWith("/sign-in") ? next : null, href);
      }
      assert.doesNotMatch(html, /evil\.example|javascript:/);
      assert.deepEqual(h.calls, []);
    }
  });
}
