/**
 * HERO-45 integration: a role-less single account that taps Find Footage
 * "Not now" lands on approved public beach/date browsing, not the
 * surfer-gated /app (which would bounce to profile setup). No private
 * discovery permission or role is granted on the way.
 * Real production actions run in a VM; only Next/Supabase I/O is stubbed.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { resolveProtectedAccess } from "../src/lib/auth/roles.ts";

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

async function runAction(relative: string, exportName: string) {
  const calls: string[] = [];
  const deny = (name: string) => () => { calls.push(name); throw new Error(`Forbidden: ${name}`); };
  const mocks: Record<string, Record<string, unknown>> = {
    "next/navigation": { redirect: (target: string) => { throw new Error(`REDIRECT ${target}`); } },
    "next/cache": { revalidatePath: deny("revalidatePath") },
    "@/lib/supabase/server": { createClient: deny("createClient") },
    "@/lib/auth/beach-time": { BeachTimeError: Error, beachLocalRangeToUtc: deny("beachLocalRangeToUtc") },
    "@/lib/media/run-owned-match": { runOwnedFootageMatch: deny("runOwnedFootageMatch") },
    "@/lib/referrals/prefill": {
      clearInvitePrefill: async () => { calls.push("clearInvitePrefill"); },
      readLiveInvitePrefill: deny("readLiveInvitePrefill"),
    },
    "@/lib/auth/display-name": { normalizeDisplayName: deny("normalizeDisplayName") },
    "@/lib/auth/password": { passwordsMatch: deny("passwordsMatch"), validatePassword: deny("validatePassword") },
    "@/lib/auth/profile": { fetchUserRoles: deny("fetchUserRoles"), resolvePostAuthPath: deny("resolvePostAuthPath") },
    "@/lib/auth/roles": { canAccessPath: deny("canAccessPath") },
    "@/lib/auth/safe-redirect": { appendSafeNext: deny("appendSafeNext"), safeRedirectPath: deny("safeRedirectPath") },
  };
  const context = vm.createContext({ console, Error, Promise });
  const root = new vm.SourceTextModule(
    stripTypeScriptTypes(readFileSync(path.join(srcRoot, relative), "utf8")),
    { context, identifier: relative },
  );
  await root.link(async (specifier) => {
    const values = mocks[specifier];
    if (!values) throw new Error(`Unexpected import ${specifier}`);
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  });
  await root.evaluate();
  const action = (root.namespace as Record<string, () => Promise<void>>)[exportName];
  let target = "";
  await assert.rejects(action(), (error: unknown) => {
    target = /^REDIRECT (.*)$/.exec((error as Error).message)?.[1] ?? "";
    return target !== "";
  });
  return { target, calls };
}

describe("role-less Find Footage 'Not now' reaches public beach/date browsing", () => {
  it("skipFindFootageNow redirects to /beaches with no data access or role grant", async () => {
    const { target, calls } = await runAction("app/actions/onboarding.ts", "skipFindFootageNow");
    assert.equal(target, "/beaches");
    assert.deepEqual(calls, ["clearInvitePrefill"]);
  });

  it("legacy skipFindFootageAction also redirects to /beaches without data access", async () => {
    const { target, calls } = await runAction("app/actions/auth.ts", "skipFindFootageAction");
    assert.equal(target, "/beaches");
    assert.deepEqual(calls, []);
  });

  it("the destination is open to a role-less account and anonymous visitors", () => {
    for (const hasUser of [true, false]) {
      assert.deepEqual(resolveProtectedAccess({ pathname: "/beaches", hasUser, roles: [] }), { type: "allow" });
    }
  });

  it("private discovery stays surfer-gated: no implicit grant for role-less accounts", () => {
    for (const pathname of ["/app", "/app/footage"]) {
      assert.deepEqual(
        resolveProtectedAccess({ pathname, hasUser: true, roles: [] }),
        { type: "redirect", pathname: "/onboarding/role" },
      );
    }
  });
});
