/* eslint-disable @typescript-eslint/no-explicit-any -- actual-module VM test boundary */
// Simple MVP scope regressions for Studio drop invites and the guest Privacy
// copy. The actual invite Route Handler runs with only the token resolver
// mocked (synthetic tokens, no network, no Supabase). Valid invites must land
// on ordinary public discovery, never on deferred find-footage matching or a
// sign-in that continues into it; invalid ones keep the unavailable page.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");
const origin = "http://localhost:3000";
const FORBIDDEN_IMPORT = /supabase\/(server|admin)|onboarding|run-owned-match|match-footage|claims|sessions/;

type Prefill = { beachSlug: string; prefillLocalDate: string | null; tokenHash: string };

function loadRoute(resolve: (token: string) => Promise<Prefill | null>) {
  const calls: string[] = [];
  const cache = new Map<string, any>();
  function load(relative: string): any {
    const filename = path.resolve(root, relative);
    if (cache.has(filename)) return cache.get(filename);
    const mod = { exports: {} as any };
    cache.set(filename, mod.exports);
    const localRequire = (name: string): any => {
      if (name === "server-only") return {};
      if (name === "next/server") return require("next/server");
      if (name === "@/lib/referrals/prefill") {
        return { resolveInviteToken: async (token: string) => { calls.push(`resolve:${token}`); return resolve(token); } };
      }
      if (FORBIDDEN_IMPORT.test(name)) throw new Error(`Forbidden import ${name}`);
      if (name.startsWith("@/") || name.startsWith(".")) {
        const base = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : path.resolve(path.dirname(filename), name);
        const resolved = [`${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate));
        assert.ok(resolved, `Missing actual module ${name}`);
        return load(path.relative(root, resolved));
      }
      throw new Error(`Unexpected dependency ${name}`);
    };
    const compiled = ts.transpileModule(readFileSync(filename, "utf8"), { fileName: filename, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
    } }).outputText;
    vm.runInNewContext(compiled, { module: mod, exports: mod.exports, require: localRequire, process, URL }, { filename });
    cache.set(filename, mod.exports);
    return mod.exports;
  }
  return { route: load("src/app/api/invite/[token]/route.ts"), calls };
}

async function hit(resolve: (token: string) => Promise<Prefill | null>, token = "synthtok_abcdefghijklmnop") {
  const { route, calls } = loadRoute(resolve);
  const request = new NextRequest(`${origin}/api/invite/${encodeURIComponent(token)}`);
  const response = await route.GET(request, { params: Promise.resolve({ token }) });
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, origin, "invite redirect left the origin");
  return { response, location, calls, setCookie: response.headers.get("set-cookie") ?? "" };
}

const SYNTH_HASH = "a".repeat(64);
const valid = (beachSlug: string, prefillLocalDate: string | null) => async () => ({ beachSlug, prefillLocalDate, tokenHash: SYNTH_HASH });

function assertNoMatchingEntry(location: URL) {
  assert.doesNotMatch(location.toString(), /find-footage|onboarding|\/sign-in|\/app\/footage|claims/);
}

function assertHashCookieExpired(setCookie: string) {
  assert.match(setCookie, /bh_invite_hash=;/);
  assert.match(setCookie, /Max-Age=0/i);
  assert.ok(!setCookie.includes(SYNTH_HASH), "valid invite must not store a matching prefill hash");
}

test("valid invite opens the beach's public gallery on the drop date", async () => {
  const { location, calls, setCookie } = await hit(valid("rincon", "2028-09-01"));
  assert.deepEqual(calls, ["resolve:synthtok_abcdefghijklmnop"], "token is still validated live");
  assert.equal(location.pathname, "/beaches/rincon");
  assert.equal(location.searchParams.get("captureDate"), "2028-09-01");
  assertNoMatchingEntry(location);
  assertHashCookieExpired(setCookie);
});

test("valid invite with no or malformed date opens the beach gallery unfiltered", async () => {
  for (const date of [null, "", "2028-02-30", "2028-09-01T00:00:00Z", "x&page=9"]) {
    const { location } = await hit(valid("dominical", date));
    assert.equal(location.pathname, "/beaches/dominical", String(date));
    assert.equal(location.search, "", String(date));
    assertNoMatchingEntry(location);
  }
});

test("valid invite for a beach outside the public directory falls back to /beaches", async () => {
  for (const slug of ["not-a-directory-beach", "../app/footage", "//evil.example", "rincon/../../onboarding/find-footage"]) {
    const { location } = await hit(valid(slug, "2028-09-01"));
    assert.equal(location.pathname, "/beaches", slug);
    assert.equal(location.search, "", slug);
    assertNoMatchingEntry(location);
  }
});

test("invalid, expired or revoked invites keep the unavailable page and clear the cookie", async () => {
  const { location, setCookie } = await hit(async () => null);
  assert.equal(location.pathname, "/invite/invalid");
  assert.equal(location.search, "");
  assertHashCookieExpired(setCookie);
});

test("route source has no sign-in or find-footage handoff", () => {
  const source = readFileSync(path.join(root, "src/app/api/invite/[token]/route.ts"), "utf8");
  assert.match(source, /resolveInviteToken/);
  assert.match(source, /\/invite\/invalid/);
  assert.doesNotMatch(source, /find-footage|\/sign-in|createClient|referralTokenId|JSON\.stringify/);
});

test("invite unavailable pages and Studio share copy do not route into matching", () => {
  for (const relative of ["src/app/invite/[token]/page.tsx", "src/app/invite/invalid/page.tsx"]) {
    const source = readFileSync(path.join(root, relative), "utf8");
    assert.doesNotMatch(source, /find-footage/, relative);
    assert.match(source, /href="\/beaches"/, relative);
  }
  const share = readFileSync(path.join(root, "src/app/studio/drops/[id]/share/page.tsx"), "utf8");
  assert.doesNotMatch(share, /find-footage|general onboarding/);
  assert.match(share, /never\s+unlocks private media/);
});

test("guest Privacy copy states matching and claims are not active", () => {
  const source = readFileSync(path.join(root, "src/app/privacy/page.tsx"), "utf8");
  const text = source.replace(/\s+/g, " ");
  assert.match(text, /Footage matching and identity claims are not part of this MVP\./);
  assert.doesNotMatch(text, /matching is opt-in|claims need independent review|match candidates/i);
});
