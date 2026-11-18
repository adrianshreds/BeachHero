/* eslint-disable @typescript-eslint/no-explicit-any -- actual-module VM test boundary */
/**
 * HERO-45 correction 1: the signed-in-account guard mirrors the SQL
 * capability (non-anonymous + profile row), role selection is retired
 * without granting roles, and Studio is reachable from app navigation.
 * Production modules run in a VM; only Next/Supabase I/O is stubbed.
 * No DB/Auth/Storage runtime: RLS behaviour remains a separate runtime gate.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(webRoot, "src");
const require = createRequire(import.meta.url);
const MEDIA_ID = "11111111-1111-4111-8111-111111111111";

type Account = {
  user: Record<string, unknown> | null;
  roles?: string[];
  profile?: Record<string, unknown> | null;
  profileError?: boolean;
  /** Row returned by `update(...).select("id")`; undefined = the caller's own row. */
  updatedRow?: Record<string, unknown> | null;
  updateError?: boolean;
};

function fakeSupabase(account: Account) {
  const calls: string[] = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: account.user } }) },
    from(table: string) {
      calls.push(`from:${table}`);
      const listResult =
        table === "user_roles"
          ? { data: (account.roles ?? []).map((role) => ({ role })), error: null }
          : { data: null, error: null };
      let updating = false;
      const filters: string[] = [];
      const updateResult = () => {
        if (account.updateError) return { data: null, error: { message: "synthetic update failure" } };
        const row = account.updatedRow === undefined ? { id: (account.user as any)?.id } : account.updatedRow;
        return { data: row, error: null };
      };
      const builder: any = {
        select(columns: string) { if (updating) calls.push(`returning:${table}:${columns}`); return builder; },
        eq(column: string, value: unknown) { filters.push(`${column}=${value}`); if (updating) calls.push(`filter:${table}:${column}=${value}`); return builder; },
        update(value: unknown) { updating = true; calls.push(`update:${table}:${JSON.stringify(value)}`); return builder; },
        upsert(value: unknown) { calls.push(`upsert:${table}:${JSON.stringify(value)}`); return Promise.resolve({ error: null }); },
        insert(value: unknown) { calls.push(`insert:${table}:${JSON.stringify(value)}`); return Promise.resolve({ error: null }); },
        maybeSingle: async () =>
          updating
            ? updateResult()
            : table === "profiles"
            ? account.profileError
              ? { data: null, error: { message: "synthetic failure" } }
              : { data: account.profile === undefined ? { id: "u" } : account.profile, error: null }
            : table === "media_assets"
            ? { data: { id: MEDIA_ID, media_type: "photo", content_type: "image/jpeg" }, error: null } // HERO-43 pre-publication read
            : { data: null, error: null },
        then(resolve: (value: unknown) => unknown) {
          // A bare awaited update reports no row information (zero rows look like success).
          const result = updating ? { data: null, error: account.updateError ? { message: "synthetic update failure" } : null } : listResult;
          return Promise.resolve(result).then(resolve);
        },
      };
      return builder;
    },
    rpc: async (name: string) => { calls.push(`rpc:${name}`); return { data: MEDIA_ID, error: null }; },
  };
  return { client, calls };
}

async function loadEsm(relative: string, account: Account) {
  const supabase = fakeSupabase(account);
  let clients = 0;
  const mocks: Record<string, Record<string, unknown>> = {
    "next/navigation": { redirect: (target: string) => { throw new Error(`REDIRECT ${target}`); } },
    "next/cache": { revalidatePath(target: string) { supabase.calls.push(`revalidate:${target}`); } },
    "@/lib/supabase/server": { createClient: async () => { clients++; return supabase.client; } },
    "@/lib/supabase/admin": { createAdminClient: () => { throw new Error("publication tests must not use the service role"); } },
    "./password": { userHasPasswordEnabled: () => false },
    "@/lib/auth/password": { userHasPasswordEnabled: () => false, passwordsMatch: () => true, validatePassword: () => ({ ok: true }) },
    "@/lib/auth/beach-time": { BeachTimeError: Error, beachLocalRangeToUtc() {}, formatDateInTimeZone() {}, zonedWallTimeToUtc() {} },
    "@/lib/media/drop-capture-lock": { isSurfDropCaptureLocked() {} },
    "@/lib/media/upload-rules": { MEDIA_MAX_BYTES: 52_428_800, MEDIA_PRIVATE_BUCKET: "media-private", assertOwnedStoragePath() {}, buildPrivateMediaPath() {}, validateMediaFile() {} },
  };
  const context = vm.createContext({ console, URL, URLSearchParams, encodeURIComponent, Error, Promise, FormData });
  const cache = new Map<string, vm.SourceTextModule>();
  const load = (file: string) => {
    if (!cache.has(file)) {
      cache.set(file, new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(file, "utf8")), { context, identifier: file }));
    }
    return cache.get(file)!;
  };
  const link = async (specifier: string, referencing: vm.Module): Promise<vm.Module> => {
    const values = mocks[specifier];
    if (values) {
      return new vm.SyntheticModule(Object.keys(values), function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
      }, { context });
    }
    let file: string | null = null;
    if (specifier.startsWith("@/")) file = path.join(srcRoot, specifier.slice(2));
    else if (specifier.startsWith(".")) file = path.resolve(path.dirname(referencing.identifier), specifier);
    if (!file) throw new Error(`Unexpected import ${specifier}`);
    return load(file.endsWith(".ts") ? file : `${file}.ts`);
  };
  const root = load(path.join(srcRoot, relative));
  await root.link(link);
  await root.evaluate();
  return { mod: root.namespace as any, calls: supabase.calls, clients: () => clients };
}

const ANON = { id: "anon", is_anonymous: true };
const NORMAL = { id: "normal", is_anonymous: false, email: "synthetic@example.test" };

describe("signed-in-account guard mirrors the SQL capability", () => {
  it("admits a confirmed account with a profile and no chosen role", async () => {
    const { mod } = await loadEsm("lib/auth/guards.ts", { user: NORMAL, roles: [] });
    const out = await mod.requireRolesOrRedirect("signed-in-account", { nextPath: "/studio" });
    assert.equal(out.userId, "normal");
  });

  for (const [name, account] of [
    ["anonymous Supabase session", { user: ANON, roles: [] }],
    ["anonymous session holding a role row", { user: ANON, roles: ["photographer"] }],
    ["account without a profile row", { user: NORMAL, roles: [], profile: null }],
    ["profile lookup failure (fail closed)", { user: NORMAL, roles: [], profileError: true }],
  ] as const) {
    it(`rejects ${name} with a sign-in redirect`, async () => {
      const { mod } = await loadEsm("lib/auth/guards.ts", account as Account);
      await assert.rejects(
        mod.requireRolesOrRedirect("signed-in-account", { nextPath: "/studio/media" }),
        /REDIRECT \/sign-in\?next=%2Fstudio%2Fmedia/,
      );
    });
  }

  it("leaves explicit moderator role gates unchanged", async () => {
    const ok = await loadEsm("lib/auth/guards.ts", { user: NORMAL, roles: ["moderator"] });
    assert.equal((await ok.mod.requireRolesOrRedirect(["moderator"], { nextPath: "/mod" })).userId, "normal");
    const denied = await loadEsm("lib/auth/guards.ts", { user: NORMAL, roles: [] });
    await assert.rejects(denied.mod.requireRolesOrRedirect(["moderator"], { nextPath: "/mod" }), /REDIRECT \/onboarding\/role/);
  });
});

describe("studio actions refuse non-capable sessions before any RPC", () => {
  for (const [name, account] of [
    ["anonymous", { user: ANON, roles: [] }],
    ["missing profile", { user: NORMAL, roles: [], profile: null }],
  ] as const) {
    it(`${name}: publication acquires no RPC`, async () => {
      const { mod, calls } = await loadEsm("app/actions/studio.ts", account as Account);
      await assert.rejects(mod.requestMediaPublicationAction(MEDIA_ID), /REDIRECT \/sign-in/);
      assert.ok(!calls.some((call) => call.startsWith("rpc:")), calls.join());
    });
  }

  it("confirmed role-less account reaches the owner-scoped RPC", async () => {
    const { mod, calls } = await loadEsm("app/actions/studio.ts", { user: NORMAL, roles: [] });
    assert.equal((await mod.requestMediaPublicationAction(MEDIA_ID)).ok, true);
    assert.ok(calls.includes("rpc:publish_owned_media"));
  });
});

describe("role selection is retired without granting roles", () => {
  it("stale selectRolesAction posts are refused before any data access", async () => {
    const { mod, calls, clients } = await loadEsm("app/actions/auth.ts", { user: NORMAL, roles: [] });
    const form = new FormData();
    form.append("roles", "surfer");
    form.append("roles", "photographer");
    form.append("roles", "moderator");
    form.append("display_name", "Synthetic Name");
    const out = await mod.selectRolesAction(null, form);
    assert.equal(out.ok, false);
    assert.deepEqual(calls, []);
    assert.equal(clients(), 0);
  });

  it("profile setup saves only the display name (no role or primary_role writes)", async () => {
    const { mod, calls } = await loadEsm("app/actions/auth.ts", { user: NORMAL, roles: [] });
    const form = new FormData();
    form.append("display_name", "Synthetic Name");
    form.append("roles", "photographer");
    form.append("primary_role", "moderator");
    const out = await mod.saveDisplayNameAction(null, form);
    assert.deepEqual({ ok: out.ok, redirectTo: out.redirectTo }, { ok: true, redirectTo: "/studio" });
    const writes = calls.filter((call) => /^(update|upsert|insert):/.test(call));
    assert.deepEqual(writes, ['update:profiles:{"display_name":"Synthetic Name"}']);
    assert.ok(calls.includes("filter:profiles:id=normal"), "update stays owner-filtered");
    assert.ok(calls.includes("returning:profiles:id"), "update returns the touched row id");
    assert.ok(calls.includes("revalidate:/"));
  });

  for (const [name, account] of [
    ["zero-row success (missing profile)", { updatedRow: null }],
    ["row without id", { updatedRow: { id: null } }],
    ["foreign/mismatched row", { updatedRow: { id: "someone-else" } }],
    ["update query error", { updateError: true }],
  ] as const) {
    it(`profile setup fails closed on ${name}: no success, redirect or revalidation`, async () => {
      const { mod, calls } = await loadEsm("app/actions/auth.ts", { user: NORMAL, roles: [], ...account } as Account);
      const form = new FormData();
      form.append("display_name", "Synthetic Name");
      const out = await mod.saveDisplayNameAction(null, form);
      assert.equal(out.ok, false);
      assert.equal(out.redirectTo, undefined);
      assert.equal(typeof out.message, "string");
      assert.ok(!calls.some((call) => call.startsWith("revalidate:")), calls.join());
      assert.ok(!calls.some((call) => /^(upsert|insert):/.test(call)), "no implicit profile insert or role grant");
    });
  }

  it("profile setup refuses anonymous sessions without writes", async () => {
    const { mod, calls } = await loadEsm("app/actions/auth.ts", { user: ANON, roles: [] });
    const form = new FormData();
    form.append("display_name", "Synthetic Name");
    assert.equal((await mod.saveDisplayNameAction(null, form)).ok, false);
    assert.ok(!calls.some((call) => /^(update|upsert|insert):/.test(call)));
  });
});

// ---------------------------------------------------------------------------
// Rendered controls (React server render of the actual components/pages).
// ---------------------------------------------------------------------------

function renderHarness(roles: string[]) {
  const cache = new Map<string, any>();
  function load(relative: string): any {
    const filename = path.resolve(webRoot, relative);
    if (cache.has(filename)) return cache.get(filename);
    const mod = { exports: {} as any };
    cache.set(filename, mod.exports);
    const localRequire = (name: string): any => {
      if (name === "server-only") return {};
      if (name === "next/link") return { __esModule: true, default: "a" };
      if (name === "next/navigation") return {
        usePathname: () => "/app",
        useRouter: () => ({ push() {} }),
        redirect: (target: string) => { throw new Error(`REDIRECT ${target}`); },
      };
      if (name === "@/app/actions/auth") return { saveDisplayNameAction: async () => ({ ok: false }), selectRolesAction: async () => ({ ok: false }) };
      if (name === "@/lib/supabase/server") return { createClient: async () => fakeSupabase({ user: NORMAL, roles, profile: { display_name: "Synthetic" } }).client };
      if (name === "@/lib/auth/profile") return { fetchUserRoles: async () => roles };
      if (name.startsWith("react")) return require(name);
      if (name.startsWith("@/") || name.startsWith(".")) {
        const base = name.startsWith("@/") ? path.join(srcRoot, name.slice(2)) : path.resolve(path.dirname(filename), name);
        const resolved = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate));
        assert.ok(resolved, `Missing actual module ${name}`);
        return load(path.relative(webRoot, resolved!));
      }
      throw new Error(`Unexpected dependency ${name}`);
    };
    const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { fileName: filename, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require: localRequire, console }, { filename });
    cache.set(filename, mod.exports);
    return mod.exports;
  }
  return load;
}

const studioLink = /<a[^>]*href="\/studio"[^>]*>[^<]*Studio[^<]*<\/a>/;

describe("Studio is visibly reachable from app navigation", () => {
  for (const roles of [["surfer"], ["surfer", "photographer"], ["moderator"]]) {
    it(`AppNav renders a Studio link (${roles.join("+")})`, () => {
      const html = renderToStaticMarkup(renderHarness(roles)("src/components/app-nav.tsx").AppNav());
      assert.match(html, studioLink);
      assert.ok(html.includes('href="/app/footage"'));
    });

    it(`app home renders a Studio control (${roles.join("+")})`, async () => {
      const page = renderHarness(roles)("src/app/app/page.tsx").default;
      const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve({}) }));
      assert.match(html, studioLink);
    });
  }
});

describe("onboarding no longer offers surfer/photographer selection", () => {
  it("renders display-name setup only", async () => {
    const page = renderHarness([])("src/app/onboarding/role/page.tsx").default;
    const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve({}) }));
    assert.doesNotMatch(html, /name="roles"|value="surfer"|value="photographer"|value="moderator"/);
    assert.match(html, /name="display_name"/);
    assert.match(html, />Continue</);
  });

  it("wrong-role notice does not invite choosing a role", async () => {
    const page = renderHarness([])("src/app/onboarding/role/page.tsx").default;
    const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve({ error: "wrong-role" }) }));
    assert.match(html, /role="alert"/);
    assert.doesNotMatch(html, /Pick the roles/i);
  });
});
