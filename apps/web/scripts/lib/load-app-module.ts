/**
 * TES simple MVP: loads a real `src/**.ts` module (types stripped, otherwise
 * unmodified) in a node:vm context so a live suite can run production server
 * actions, libraries and route handlers against a disposable local Supabase.
 *
 * Only Next.js request wrappers are swapped:
 * - `@/lib/supabase/server` returns the Supabase client passed in (a signed-in
 *   user's real client, or a real anonymous client for visitors);
 * - `@/lib/supabase/admin` returns the given service-role client;
 * - `@/lib/auth/guards` returns the given user instead of reading cookies;
 * - `next/cache`, `next/navigation` and `server-only` are inert.
 * Every other `@/` import is the real module. Same approach as
 * load-studio-actions.ts. Requires `node --experimental-vm-modules`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

export type AppModuleBoundary = {
  client: unknown;
  admin?: unknown;
  userId?: string | null;
  roles?: string[];
};

export async function loadAppModule<T = Record<string, unknown>>(
  spec: string,
  boundary: AppModuleBoundary,
): Promise<T> {
  const context = vm.createContext({
    console,
    crypto: globalThis.crypto,
    Response,
    Request,
    Headers,
    URL,
    URLSearchParams,
    FormData,
    TextEncoder,
    TextDecoder,
  });
  const notAvailable = () => {
    throw new Error("NEXT_REDIRECT_OR_NOT_FOUND");
  };
  const guardUser = async () => {
    if (!boundary.userId) notAvailable();
    return { userId: boundary.userId, roles: boundary.roles ?? [] };
  };
  const stubs: Record<string, Record<string, unknown>> = {
    "server-only": {},
    "next/cache": { revalidatePath() {}, revalidateTag() {} },
    "next/navigation": { notFound: notAvailable, redirect: notAvailable, unstable_rethrow() {} },
    "@/lib/supabase/server": { createClient: async () => boundary.client },
    "@/lib/supabase/admin": {
      createAdminClient: () => {
        assert.ok(boundary.admin, `${spec} needs a service-role client`);
        return boundary.admin;
      },
    },
    "@/lib/auth/guards": {
      requireRolesOrRedirect: async (required: string[] | string) => {
        const user = await guardUser();
        if (Array.isArray(required) && !required.some((r) => user.roles.includes(r))) notAvailable();
        return user;
      },
      requireSignedInAccountOrRedirect: guardUser,
      requireUserOrRedirect: guardUser,
    },
  };
  const cache = new Map<string, vm.Module>();
  async function load(dep: string): Promise<vm.Module> {
    const cached = cache.get(dep);
    if (cached) return cached;
    let mod: vm.Module;
    const values = stubs[dep];
    if (values) {
      mod = new vm.SyntheticModule(Object.keys(values), function () {
        for (const [k, v] of Object.entries(values)) this.setExport(k, v);
      }, { context });
    } else {
      assert.ok(dep.startsWith("@/"), `unexpected dependency ${dep} (from ${spec})`);
      const file = new URL(`../../src/${dep.slice(2)}.ts`, import.meta.url);
      mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(file, "utf8")), {
        context,
        identifier: file.href,
      });
    }
    cache.set(dep, mod);
    if (mod.status === "unlinked") await mod.link(load);
    return mod;
  }
  const root = await load(spec);
  await root.evaluate();
  return root.namespace as unknown as T;
}
