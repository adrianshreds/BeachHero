/**
 * HERO-45 single normal account: any signed-in, non-anonymous account can
 * upload and manage its OWN media without choosing surfer vs photographer.
 * Anonymous browsing is unchanged and moderator privilege is not widened.
 *
 * App guards are executed for real (roles.ts, guards.ts, profile.ts and
 * actions/studio.ts run in a vm with only Next/Supabase I/O stubbed).
 * SQL is checked statically against the effective migration chain: no DB,
 * Auth or Storage runtime is used, so RLS runtime behaviour is NOT exercised
 * here and remains a separate runtime gate.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  canAccessPath,
  homePathForRoles,
  resolveProtectedAccess,
  type AppRole,
} from "../src/lib/auth/roles.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.join(here, "../src");
const migrationsDir = path.join(here, "../../../supabase/migrations");
const MIGRATION = "20261114010100_single_account_media_capability.sql";
const MEDIA_ID = "11111111-1111-4111-8111-111111111111";

const OWN_MEDIA_ROUTES = [
  "/studio",
  "/studio/upload",
  "/studio/upload/bulk",
  "/studio/media",
  "/studio/drops",
  "/studio/drops/new",
  `/studio/drops/${MEDIA_ID}`,
];
const SHARE_ROUTE = `/studio/drops/${MEDIA_ID}/share`;

describe("route decisions for a single normal account", () => {
  it("lets a signed-in account with no chosen role open own-media studio routes", () => {
    for (const pathname of OWN_MEDIA_ROUTES) {
      for (const roles of [[], ["surfer"]] as AppRole[][]) {
        assert.deepEqual(
          resolveProtectedAccess({ pathname, hasUser: true, roles }),
          { type: "allow" },
          `${pathname} with roles ${JSON.stringify(roles)}`,
        );
        assert.equal(canAccessPath(pathname, roles), true);
      }
    }
  });

  it("keeps anonymous visitors out of studio and public browsing open", () => {
    for (const pathname of OWN_MEDIA_ROUTES) {
      assert.deepEqual(
        resolveProtectedAccess({ pathname, hasUser: false, roles: [] }),
        { type: "redirect", pathname: "/sign-in", search: { next: pathname } },
      );
    }
    for (const pathname of ["/", "/beaches", "/beaches/x", "/beaches/x/media/y", "/photographers"]) {
      assert.deepEqual(
        resolveProtectedAccess({ pathname, hasUser: false, roles: [] }),
        { type: "allow" },
      );
    }
  });

  it("does not hand moderator routes to ordinary accounts", () => {
    for (const pathname of ["/mod", "/mod/reports", "/mod/reports/x"]) {
      for (const roles of [[], ["surfer"], ["photographer"], ["surfer", "photographer"]] as AppRole[][]) {
        assert.equal(canAccessPath(pathname, roles), false);
        assert.equal(
          resolveProtectedAccess({ pathname, hasUser: true, roles }).type,
          "redirect",
        );
      }
      assert.deepEqual(
        resolveProtectedAccess({ pathname, hasUser: true, roles: ["moderator"] }),
        { type: "allow" },
      );
    }
  });

  it("isolates referral sharing (private discovery) to existing photographer/moderator roles", () => {
    assert.equal(canAccessPath(SHARE_ROUTE, []), false);
    assert.equal(canAccessPath(SHARE_ROUTE, ["surfer"]), false);
    assert.equal(canAccessPath(SHARE_ROUTE, ["photographer"]), true);
    assert.equal(canAccessPath(SHARE_ROUTE, ["moderator"]), true);
  });

  it("keeps surfer discovery role-gated (product choice not made here)", () => {
    assert.deepEqual(
      resolveProtectedAccess({ pathname: "/app/footage", hasUser: true, roles: [] }),
      { type: "redirect", pathname: "/onboarding/role" },
    );
  });

  it("sends a new role-less account to its media home instead of forcing a role choice", () => {
    assert.equal(homePathForRoles([]), "/studio");
    assert.equal(homePathForRoles(["surfer"]), "/app");
    assert.equal(homePathForRoles(["photographer"]), "/studio");
    assert.equal(homePathForRoles(["moderator"]), "/mod");
  });
});

// ---------------------------------------------------------------------------
// Execute real server modules with only I/O stubbed.
// ---------------------------------------------------------------------------

class RedirectSignal extends Error {
  constructor(target: string) {
    super(`REDIRECT ${target}`);
  }
}

type FakeUser = { id: string } | null;

function fakeSupabase(user: FakeUser, roles: string[]) {
  const calls: Array<[string, unknown]> = [];
  const chain = (table: string) => {
    const result =
      table === "user_roles"
        ? { data: roles.map((role) => ({ role })), error: null }
        : { data: null, error: null };
    // HERO-43: publication reads the owner's media row first (photo here, so no Storage read-back).
    const single =
      table === "profiles"
        ? { data: { id: user?.id }, error: null }
        : table === "media_assets"
        ? { data: { id: MEDIA_ID, media_type: "photo", content_type: "image/jpeg" }, error: null }
        : { data: null, error: null };
    const builder: Record<string, unknown> = {
      select() { return builder; },
      eq() { return builder; },
      update(value: unknown) { calls.push([`update:${table}`, value]); return builder; },
      maybeSingle: async () => single,
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(result).then(resolve); },
    };
    return builder;
  };
  return {
    calls,
    client: {
      auth: { getUser: async () => ({ data: { user } }) },
      from: (table: string) => chain(table),
      rpc: async (name: string, args: unknown) => {
        calls.push([name, args]);
        return { data: MEDIA_ID, error: null };
      },
    },
  };
}

async function loadModule(relative: string, mocks: Record<string, Record<string, unknown>>) {
  const context = vm.createContext({ console, URL, encodeURIComponent, Error, Promise });
  const cache = new Map<string, vm.SourceTextModule>();
  const load = async (file: string): Promise<vm.SourceTextModule> => {
    const cached = cache.get(file);
    if (cached) return cached;
    const code = stripTypeScriptTypes(readFileSync(file, "utf8"));
    const mod = new vm.SourceTextModule(code, { context, identifier: file });
    cache.set(file, mod);
    return mod;
  };
  const link = async (specifier: string, referencing: vm.Module): Promise<vm.Module> => {
    if (mocks[specifier]) {
      const values = mocks[specifier];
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
  const root = await load(path.join(srcRoot, relative));
  await root.link(link);
  await root.evaluate();
  return root.namespace as Record<string, (...args: unknown[]) => Promise<unknown>>;
}

function serverMocks(user: FakeUser, roles: string[]) {
  const supabase = fakeSupabase(user, roles);
  const mocks: Record<string, Record<string, unknown>> = {
    "next/navigation": { redirect: (target: string) => { throw new RedirectSignal(target); } },
    "next/cache": { revalidatePath() {} },
    "@/lib/supabase/server": { createClient: async () => supabase.client },
    "@/lib/supabase/admin": { createAdminClient: () => { throw new Error("photo tests must not use the service role"); } },
    "./password": { userHasPasswordEnabled: () => false },
    "@/lib/auth/beach-time": {
      BeachTimeError: Error,
      beachLocalRangeToUtc() {},
      formatDateInTimeZone() {},
      zonedWallTimeToUtc() {},
    },
    "@/lib/media/drop-capture-lock": { isSurfDropCaptureLocked() {} },
    "@/lib/media/upload-rules": {
      MEDIA_MAX_BYTES: 52_428_800,
      MEDIA_PRIVATE_BUCKET: "media-private",
      assertOwnedStoragePath() {},
      buildPrivateMediaPath() {},
      validateMediaFile() {},
    },
  };
  return { supabase, mocks };
}

describe("server guards executed against production modules", () => {
  it("ordinary role-less account passes the studio own-media guard", async () => {
    const { mocks } = serverMocks({ id: "ordinary" }, []);
    const guards = await loadModule("lib/auth/guards.ts", mocks);
    const out = await guards.requireRolesOrRedirect("signed-in-account", { nextPath: "/studio" });
    assert.deepEqual(JSON.parse(JSON.stringify(out)), { userId: "ordinary", roles: [] });
  });

  it("anonymous request is redirected to sign-in by the same guard", async () => {
    const { mocks } = serverMocks(null, []);
    const guards = await loadModule("lib/auth/guards.ts", mocks);
    await assert.rejects(
      guards.requireRolesOrRedirect("signed-in-account", { nextPath: "/studio/media" }),
      (error: unknown) => error instanceof Error && /REDIRECT \/sign-in\?next=%2Fstudio%2Fmedia/.test(error.message),
    );
  });

  it("ordinary account is still refused by the moderator guard", async () => {
    for (const roles of [[], ["surfer"], ["photographer"]]) {
      const { mocks } = serverMocks({ id: "ordinary" }, roles);
      const guards = await loadModule("lib/auth/guards.ts", mocks);
      await assert.rejects(
        guards.requireRolesOrRedirect(["moderator"], { nextPath: "/mod" }),
        /REDIRECT \/onboarding\/role/,
      );
    }
    const { mocks } = serverMocks({ id: "mod" }, ["moderator"]);
    const guards = await loadModule("lib/auth/guards.ts", mocks);
    const ok = await guards.requireRolesOrRedirect(["moderator"], { nextPath: "/mod" });
    assert.equal((ok as { userId: string }).userId, "mod");
  });

  it("post-auth landing for a role-less account is the media studio", async () => {
    const { client } = fakeSupabase({ id: "ordinary" }, []);
    const { mocks } = serverMocks({ id: "ordinary" }, []);
    const profile = await loadModule("lib/auth/profile.ts", mocks);
    assert.equal(await profile.resolvePostAuthPath(client, { id: "ordinary" }), "/studio");
  });

  it("studio publication action reaches the owner-scoped RPC for a role-less account", async () => {
    const { supabase, mocks } = serverMocks({ id: "ordinary" }, []);
    const studio = await loadModule("app/actions/studio.ts", mocks);
    const out = (await studio.requestMediaPublicationAction(MEDIA_ID)) as { ok: boolean };
    assert.equal(out.ok, true);
    assert.deepEqual(supabase.calls.map(([name]) => name), ["publish_owned_media"]);
  });

  it("anonymous studio publication acquires no RPC", async () => {
    const { supabase, mocks } = serverMocks(null, []);
    const studio = await loadModule("app/actions/studio.ts", mocks);
    await assert.rejects(studio.requestMediaPublicationAction(MEDIA_ID), /REDIRECT \/sign-in/);
    assert.equal(supabase.calls.length, 0);
  });

  it("studio pages and layout use the account requirement, share page keeps photographer gate", () => {
    for (const relative of [
      "app/studio/layout.tsx",
      "app/studio/media/page.tsx",
      "app/studio/drops/page.tsx",
      "app/studio/drops/[id]/page.tsx",
      "app/studio/upload/bulk/page.tsx",
      "app/actions/studio.ts",
    ]) {
      const source = readFileSync(path.join(srcRoot, relative), "utf8");
      assert.match(source, /requireRolesOrRedirect\("signed-in-account"/, relative);
      assert.doesNotMatch(source, /\["photographer", "moderator"\]/, relative);
    }
    const share = readFileSync(path.join(srcRoot, "app/studio/drops/[id]/share/page.tsx"), "utf8");
    assert.match(share, /requireRolesOrRedirect\(\["photographer", "moderator"\]/);
    const mod = readFileSync(path.join(srcRoot, "app/mod/layout.tsx"), "utf8");
    assert.match(mod, /requireRolesOrRedirect\(\["moderator"\]/);
  });
});

// ---------------------------------------------------------------------------
// Static effective-schema analysis of the forward migration chain.
// ---------------------------------------------------------------------------

type Effective = Map<string, string>;

function effectiveObjects(upTo?: string, inclusive = false): Effective {
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const objects: Effective = new Map();
  for (const file of files) {
    if (upTo && (inclusive ? file > upTo : file >= upTo)) break;
    const sql = readFileSync(path.join(migrationsDir, file), "utf8").replace(/^\s*--.*$/gm, "");
    const re =
      /drop\s+policy\s+if\s+exists\s+(\w+)\s+on\s+([\w.]+)\s*;|create\s+policy\s+(\w+)\s+on\s+([\w.]+)[\s\S]*?;|create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(([^)]*)\)[\s\S]*?\$\$[\s\S]*?\$\$\s*;/gi;
    for (const m of sql.matchAll(re)) {
      if (m[1]) objects.delete(`policy ${m[1]} on ${m[2]}`);
      else if (m[3]) objects.set(`policy ${m[3]} on ${m[4]}`, m[0]);
      else objects.set(`function ${m[5]}`, m[0]);
    }
  }
  return objects;
}

const PHOTOGRAPHER_GATE = /has_role\('photographer'\)/;

function photographerGated(objects: Effective): string[] {
  return [...objects].filter(([, body]) => PHOTOGRAPHER_GATE.test(body)).map(([key]) => key).sort();
}

const OWN_MEDIA_OBJECTS = [
  "function finalize_media_upload",
  "function publish_owned_media",
  "policy media_assets_owner_insert on public.media_assets",
  "policy media_assets_owner_update on public.media_assets",
  "policy media_private_photographer_write on storage.objects",
  "policy surf_drops_owner_all on public.surf_drops",
];

function normalize(sql: string): string {
  return sql
    .replace(/create\s+(or\s+replace\s+)?function/i, "create function")
    .replace(/\s+/g, " ")
    .trim();
}

describe("forward migration 20261114010100 (static, no DB executed)", () => {
  const sql = readFileSync(path.join(migrationsDir, MIGRATION), "utf8");
  // Top-level statements only: copied function bodies legitimately update rows.
  const code = sql.replace(/^\s*--.*$/gm, "").replace(/\$\$[\s\S]*?\$\$/g, "$$$$");
  const before = effectiveObjects(MIGRATION);
  // State as of this migration (later chronological migrations may refine
  // bodies but must keep the gate: checked against `after`).
  const atMigration = effectiveObjects(MIGRATION, true);
  const after = effectiveObjects();

  it("baseline control: own-media writes were photographer-role gated before", () => {
    for (const key of OWN_MEDIA_OBJECTS) {
      assert.ok(before.has(key), `missing baseline ${key}`);
      assert.match(before.get(key)!, PHOTOGRAPHER_GATE, key);
    }
  });

  it("after: own-media objects use the account capability, ownership kept", () => {
    for (const key of OWN_MEDIA_OBJECTS) {
      const body = after.get(key)!;
      assert.doesNotMatch(body, PHOTOGRAPHER_GATE, key);
      assert.match(body, /public\.can_manage_own_media\(\)/, key);
      assert.match(
        body,
        /photographer_id\s*=\s*auth\.uid\(\)|photographer_id is distinct from v_uid|auth\.uid\(\)::text\s*=\s*\(storage\.foldername\(name\)\)\[1\]/,
        `${key} must stay owner scoped`,
      );
    }
  });

  it("after: only referral sharing and retired identity claims remain photographer-gated", () => {
    const remaining = photographerGated(after);
    const unexpected = remaining.filter(
      (key) => key !== "policy referral_tokens_owner_all on public.referral_tokens" && !/identity_claim/.test(key),
    );
    assert.deepEqual(unexpected, []);
    assert.ok(remaining.includes("policy referral_tokens_owner_all on public.referral_tokens"));
  });

  it("functions are byte-for-byte prior bodies except the gate token", () => {
    for (const name of ["finalize_media_upload", "publish_owned_media"]) {
      const prior = normalize(before.get(`function ${name}`)!).replace(
        "public.has_role('photographer')",
        "public.can_manage_own_media()",
      );
      assert.equal(normalize(atMigration.get(`function ${name}`)!), prior, name);
    }
  });

  it("policies keep the prior shape except the gate token", () => {
    for (const key of OWN_MEDIA_OBJECTS.filter((k) => k.startsWith("policy"))) {
      const prior = normalize(before.get(key)!).replace(
        "public.has_role('photographer')",
        "public.can_manage_own_media()",
      );
      assert.equal(normalize(atMigration.get(key)!), prior, key);
    }
  });

  it("capability requires a real signed-in, non-anonymous account with a profile", () => {
    const fn = after.get("function can_manage_own_media");
    assert.ok(fn, "can_manage_own_media defined");
    assert.match(fn!, /security definer/i);
    assert.match(fn!, /set search_path/i);
    assert.match(fn!, /auth\.uid\(\) is not null/);
    assert.match(fn!, /is_anonymous/);
    assert.match(fn!, /from public\.profiles p\s+where p\.id = auth\.uid\(\)/);
    assert.doesNotMatch(fn!, /is_moderator|service_role|user_roles/);
  });

  it("does not grant roles, moderator power or service role, nor rewrite history", () => {
    assert.doesNotMatch(code, /insert\s+into\s+public\.user_roles/i);
    assert.doesNotMatch(code, /(update|delete\s+from)\s+public\.(user_roles|profiles|media_assets|surf_drops)/i);
    assert.doesNotMatch(code, /alter\s+type|drop\s+type|function\s+public\.(has_role|is_moderator)\b/i);
    assert.doesNotMatch(code, /grant\s+[\w\s,]+\s+to\s+[\w\s,]*service_role/i);
    assert.doesNotMatch(code, /referral_tokens|identity_claims/i);
    assert.equal(
      after.get("function is_moderator"),
      before.get("function is_moderator"),
    );
    assert.equal(after.get("function has_role"), before.get("function has_role"));
  });
});
