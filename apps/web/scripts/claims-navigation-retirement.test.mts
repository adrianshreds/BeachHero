/* eslint-disable @typescript-eslint/no-explicit-any -- actual-module VM test boundary */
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
const gone = /claims|That(?:’|&#x27;|')s me|\/mod\/disputes|identity review/i;
function harness(options: { pathname?: string; footage?: any; user?: boolean; noData?: boolean; sources?: Record<string, string> } = {}) {
  const calls: string[] = [];
  const notFound = new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  const cache = new Map<string, any>();
  const deny = (name: string) => (...args: any[]) => {
    void args;
    calls.push(name);
    throw new Error(`Forbidden: ${name}`);
  };
  const profileQuery: any = {};
  for (const method of ["select", "eq"]) profileQuery[method] = () => profileQuery;
  profileQuery.maybeSingle = async () => ({ data: { display_name: "Synthetic surfer" } });
  function load(relative: string): any {
    const filename = path.resolve(root, relative);
    if (cache.has(filename)) return cache.get(filename);
    const mod = { exports: {} as any };
    cache.set(filename, mod.exports);
    const localRequire = (name: string): any => {
      if (name === "server-only") return {};
      if (name === "next/link") return { __esModule: true, default: "a" };
      if (name === "next/navigation") return {
        usePathname: () => options.pathname ?? "/app/footage",
        useRouter: () => ({ push: deny("router.push") }),
        notFound: () => { throw notFound; }, redirect: deny("redirect"),
      };
      // A retired page has no allowed application/data dependency. Reject at
      // import, before SDK factories, Auth/profile helpers or queries can run.
      // Record first so a page cannot hide attempted acquisition in a catch.
      if (options.noData && !name.startsWith("react")) return deny(`import:${name}`)();
      if (name === "@/app/actions/auth") return { selectRolesAction: deny("role mutation"), saveDisplayNameAction: deny("profile mutation") };
      if (/claims|supabase\/admin|next\/cache/.test(name)) {
        calls.push(`import:${name}`);
        throw new Error(`Retired/private dependency imported: ${name}`);
      }
      if (name === "@/lib/media/footage-inbox") return { getFootageCandidateDetail: async (key: string) => {
        assert.equal(key, id);
        return options.footage;
      } };
      if (name === "@/lib/supabase/server") return { createClient: async () => ({
        auth: { getUser: async () => ({ data: { user: options.user === false ? null : { id } } }) },
        from: (table: string) => { assert.equal(table, "profiles"); return profileQuery; },
      }) };
      if (name === "@/lib/auth/profile") return { fetchUserRoles: async () => ["surfer", "photographer"] };
      if (name.startsWith("react")) return require(name);
      if (name.startsWith("@/") || name.startsWith(".")) {
        const base = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : path.resolve(path.dirname(filename), name);
        const resolved = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate));
        assert.ok(resolved, `Missing actual module ${name}`);
        return load(path.relative(root, resolved));
      }
      throw new Error(`Unexpected dependency ${name}`);
    };
    const compiled = ts.transpileModule(options.sources?.[relative] ?? readFileSync(filename, "utf8"), { fileName: filename, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require: localRequire, console, fetch: deny("fetch") }, { filename });
    cache.set(filename, mod.exports);
    return mod.exports;
  }
  return { load, calls, notFound };
}

for (const [file, component, links] of [
  ["app-nav", "AppNav", ["/app", "/app/footage"]],
  ["studio-nav", "StudioNav", ["/studio", "/studio/upload", "/studio/upload/bulk", "/studio/drops", "/studio/media"]],
  ["site-footer", "SiteFooter", ["/beaches", "/photographers", "/privacy", "/sign-in"]],
] as const) {
  test(`${component} actually renders surviving links without retired promotion`, () => {
    const h = harness();
    const html = renderToStaticMarkup(h.load(`src/components/${file}.tsx`)[component]());
    assert.doesNotMatch(html, gone);
    assert.doesNotMatch(html, /href="\/(?:app\/sessions|mod\/sessions|rankings\/surfhero)/);
    assert.doesNotMatch(html, /\/rankings\/beachhero/);
    for (const href of links) assert.ok(html.includes(`href="${href}"`), href);
    if (file === "app-nav") assert.match(html, /aria-current="page"/);
    assert.deepEqual(h.calls, []);
  });
}
for (const [file, links] of [
  ["app", ["/beaches", "/app/footage", "/settings/security"]],
  ["mod", ["/mod/reports"]],
  ["onboarding/role", []],
] as const) {
  test(`${file} renders no identity workflow and preserves active controls`, async () => {
    const h = harness();
    const html = renderToStaticMarkup(await h.load(`src/app/${file}/page.tsx`).default({ searchParams: Promise.resolve({ findFootage: "submitted" }) }));
    assert.doesNotMatch(html, gone);
    assert.doesNotMatch(html, /href="\/(?:app\/sessions|mod\/sessions|rankings\/surfhero)/);
    for (const href of links) assert.ok(html.includes(`href="${href}"`), href);
    if (file === "onboarding/role") {
      // HERO-45: surfer/photographer selection UI is retired.
      assert.doesNotMatch(html, /name="roles"|value="surfer"|value="photographer"/);
      assert.match(html, /name="display_name"/);
      assert.match(html, />Continue</);
    }
    assert.deepEqual(h.calls, []);
  });
}
const item = {
  beachName: "Synthetic Beach", beachSlug: "synthetic-beach", captureLocalDate: "2026-11-10",
  photographerDisplayName: "Synthetic photographer", statusLabel: "Synthetic status", statusDescription: "Synthetic permission state",
  previewAvailable: true,
};
for (const mediaType of ["photo", "video"]) {
  for (const status of ["visible_to_surfer", "pending_auth", "withdrawn", "preview-error", "preview-missing", "denied"]) {
    test(`footage ${mediaType}/${status}: permission UI survives without identity action`, async () => {
      const footage = status === "denied" ? { ok: false, message: "Not authorized" } : {
        ok: true, item: { ...item, mediaType, authorizationStatus: status.startsWith("preview-") ? "visible_to_surfer" : status },
        previewUrl: ["visible_to_surfer", "pending_auth", "withdrawn"].includes(status) ? "/api/footage/synthetic/content" : null,
        previewError: status === "preview-error" ? "Synthetic preview failure" : null,
      };
      const h = harness({ footage });
      const html = renderToStaticMarkup(await h.load("src/app/app/footage/[candidateId]/page.tsx").default({ params: Promise.resolve({ candidateId: id }) }));
      assert.doesNotMatch(html, gone);
    assert.doesNotMatch(html, /href="\/(?:app\/sessions|mod\/sessions|rankings\/surfhero)/);
      assert.ok(html.includes('href="/app/footage"'));
      if (status === "visible_to_surfer") {
        assert.match(html, mediaType === "video" ? /<video[^>]*controls=""/ : /<img[^>]*alt="Authorized private preview/);
        assert.match(html, /src="\/api\/footage\/synthetic\/content"/);
      } else assert.doesNotMatch(html, /<video|<img|src="\/api\/footage/);
      const expected = { pending_auth: "Awaiting photographer authorization", withdrawn: "Access withdrawn", "preview-error": "Preview failed to load", "preview-missing": "Preview unavailable", denied: "Footage unavailable" }[status];
      if (expected) assert.ok(html.includes(expected));
      if (status !== "denied") assert.ok(html.includes('href="/beaches/synthetic-beach"'));
      assert.deepEqual(h.calls, []);
    });
  }
}
for (const route of ["app/claims", "studio/claims", "mod/disputes"]) {
  // This mode must reject even ordinary SDK/Auth/profile acquisition.
  for (const suffix of ["", "/[id]"]) {
    test(`${route}${suffix}: no-data not-found without historical IDs or loaders`, async () => {
      const h = harness({ noData: true });
      const page = h.load(`src/app/${route}${suffix}/page.tsx`);
      const hostile = new Proxy({}, { get() { throw new Error("Historical route input must not be read"); } });
      await assert.rejects(async () => { renderToStaticMarkup(await page.default(hostile)); }, (error: unknown) => error === h.notFound);
      assert.deepEqual(h.calls, []);
    });
  }
}

test("retired rankings shell retains main/children without ranking navigation", () => {
  const h = harness({ pathname: "/rankings/surfhero" });
  const html = renderToStaticMarkup(h.load("src/app/rankings/layout.tsx").default({ children: "Preserved ranking content" }));
  assert.doesNotMatch(html, /\/rankings\/beachhero|BeachHero \(photographers\)/);
  assert.doesNotMatch(html, /aria-label="Rankings"/);
  assert.doesNotMatch(html, /href="\/rankings\/surfhero"/);
  assert.match(html, /<main[^>]*>Preserved ranking content<\/main>/);
  assert.deepEqual(h.calls, []);
});

test("no-data oracle rejects the reviewer's SDK/Auth/profile-read mutant", async () => {
  const relative = "src/app/app/claims/page.tsx";
  const mutant = 'import {notFound} from "next/navigation"; import {createClient} from "@/lib/supabase/server"; export default async function RetiredPage(){ const c=await createClient(); const u=await c.auth.getUser(); const p=await c.from("profiles").select("display_name").eq("id",u.data.user.id).maybeSingle(); if (!p.data.display_name) throw Error("must reach allowed profile read"); notFound(); }';
  const h = harness({ noData: true, sources: { [relative]: mutant } });
  await assert.rejects(async () => { await h.load(relative).default(); }, /Forbidden:/);
  assert.deepEqual(h.calls, ["import:@/lib/supabase/server"]);
});

for (const dependency of ["@/lib/supabase/server", "@/lib/supabase/admin", "@supabase/ssr", "@supabase/supabase-js", "@/lib/auth/profile", "@/lib/auth/guards", "@/lib/media/footage-inbox"]) {
  test(`no-data oracle records and rejects swallowed ${dependency} acquisition`, async () => {
    const relative = "src/app/app/claims/page.tsx";
    const mutant = `import { notFound } from "next/navigation"; export default function RetiredPage() { try { require(${JSON.stringify(dependency)}); } catch {} notFound(); }`;
    const h = harness({ noData: true, sources: { [relative]: mutant } });
    await assert.rejects(async () => { await h.load(relative).default(); }, (error: unknown) => error === h.notFound);
    assert.deepEqual(h.calls, [`import:${dependency}`]);
  });
}
