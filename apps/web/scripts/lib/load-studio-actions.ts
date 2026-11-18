/**
 * Loads the real `app/actions/studio.ts` server actions (types stripped,
 * otherwise unmodified) in a node:vm context. Only the Next.js request
 * wrappers are swapped: the cookie-bound Supabase client becomes the client
 * passed in, the redirect guard returns the given user, and cache
 * revalidation is a no-op. The service-role client (`@/lib/supabase/admin`)
 * becomes `admin`: a real service-role client in the live suite, or by default
 * a fake that reports one stable object version and accepts the HERO-80
 * duration record. Every other `@/` import is the real module.
 * Requires `node --experimental-vm-modules`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

export type StudioActionResult = {
  ok: boolean;
  message?: string;
  mediaId?: string;
  storagePath?: string;
  storageBucket?: string;
  rejection?: string;
};
export type StudioActions = {
  prepareMediaUploadAction(input: Record<string, unknown>): Promise<StudioActionResult>;
  finalizeMediaUploadAction(input: { mediaId: string }): Promise<StudioActionResult>;
  requestMediaPublicationAction(mediaId: string): Promise<StudioActionResult>;
};

/**
 * Fake service-role client: one stable object identity, record accepted. The
 * identity names `location` (default: a synthetic private path); the Studio
 * action downloads from that location.
 */
export function stableTrustedAdmin(
  calls: string[] = [],
  location: { bucket_id: string; name: string } = { bucket_id: "media-private", name: "synthetic/stable.mp4" },
) {
  return {
    calls,
    async rpc(name: string) {
      calls.push(name);
      if (name === "trusted_media_object_identity") {
        return { data: { object_id: "obj-1", object_version: "v-1", object_size: 1, ...location }, error: null };
      }
      return { data: null, error: null };
    },
  };
}

export async function loadStudioActions(
  client: unknown,
  userId: string,
  admin: unknown = stableTrustedAdmin(),
): Promise<StudioActions> {
  const context = vm.createContext({ console, crypto: globalThis.crypto });
  const stubs: Record<string, Record<string, unknown>> = {
    "next/cache": { revalidatePath() {} },
    "@/lib/supabase/server": { createClient: async () => client },
    "@/lib/supabase/admin": { createAdminClient: () => admin },
    "@/lib/auth/guards": { requireRolesOrRedirect: async () => ({ userId, roles: [] }) },
  };
  const cache = new Map<string, vm.Module>();
  async function load(spec: string): Promise<vm.Module> {
    const cached = cache.get(spec);
    if (cached) return cached;
    let mod: vm.Module;
    const values = stubs[spec];
    if (values) {
      mod = new vm.SyntheticModule(Object.keys(values), function () {
        for (const [k, v] of Object.entries(values)) this.setExport(k, v);
      }, { context });
    } else {
      assert.ok(spec.startsWith("@/"), `unexpected dependency ${spec}`);
      const file = new URL(`../../src/${spec.slice(2)}.ts`, import.meta.url);
      mod = new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(file, "utf8")), {
        context,
        identifier: file.href,
      });
    }
    cache.set(spec, mod);
    if (mod.status === "unlinked") await mod.link(load);
    return mod;
  }
  const studio = await load("@/app/actions/studio");
  await studio.evaluate();
  return studio.namespace as unknown as StudioActions;
}
