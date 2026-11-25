/**
 * Offline tests for the invite-http redirect-follow guard. No network: pure
 * URL validation plus a mocked fetch that records where cookies would go.
 *
 *   node --experimental-strip-types --test scripts/invite-redirect-origin.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  isRedirectStatus,
  resolveSameOriginRedirect,
  UnsafeRedirectError,
} from "./lib/same-origin-redirect.ts";

const BASE = "http://127.0.0.1:3000";

describe("resolveSameOriginRedirect — malicious Locations are rejected", () => {
  const malicious: Array<[string, string]> = [
    ["absolute external", "https://evil.example/api/invite/clear"],
    ["absolute external same scheme", "http://evil.example:3000/api/invite/clear"],
    ["protocol-relative", "//evil.example/api/invite/clear"],
    ["protocol-relative with port", "//evil.example:3000/onboarding/find-footage"],
    ["backslash authority", "/\\evil.example/api/invite/clear"],
    ["double backslash", "\\\\evil.example/api/invite/clear"],
    ["alternate port", "http://127.0.0.1:3001/api/invite/clear"],
    ["alternate port on alias", "http://localhost:4000/api/invite/clear"],
    ["default port drop", "http://127.0.0.1/api/invite/clear"],
    ["scheme change", "https://127.0.0.1:3000/api/invite/clear"],
    ["userinfo smuggling", "http://127.0.0.1:3000@evil.example/api/invite/clear"],
    ["credentials on trusted host", "http://user:pass@127.0.0.1:3000/x"],
    ["non-http scheme", "javascript:alert(1)"],
    ["data scheme", "data:text/html,hi"],
    ["lookalike host", "http://127.0.0.1.evil.example:3000/x"],
    ["ipv6 loopback is not an alias", "http://[::1]:3000/x"],
  ];
  for (const [name, location] of malicious) {
    it(`rejects ${name}`, () => {
      assert.throws(() => resolveSameOriginRedirect(location, BASE), UnsafeRedirectError);
    });
  }

  it("rejects missing or empty Location", () => {
    for (const location of [null, undefined, "", "   "]) {
      assert.throws(() => resolveSameOriginRedirect(location, BASE), UnsafeRedirectError);
    }
  });
});

describe("resolveSameOriginRedirect — valid same-origin Locations", () => {
  it("accepts relative path and keeps query", () => {
    const url = resolveSameOriginRedirect("/api/invite/clear?next=%2Fonboarding%2Ffind-footage", BASE);
    assert.equal(url.origin, BASE);
    assert.equal(url.pathname, "/api/invite/clear");
    assert.equal(url.searchParams.get("next"), "/onboarding/find-footage");
  });

  it("accepts absolute same origin", () => {
    const url = resolveSameOriginRedirect(`${BASE}/onboarding/find-footage`, BASE);
    assert.equal(url.toString(), `${BASE}/onboarding/find-footage`);
  });

  it("accepts localhost alias but rebuilds on the trusted origin", () => {
    const url = resolveSameOriginRedirect("http://localhost:3000/onboarding/find-footage", BASE);
    assert.equal(url.origin, BASE, "follow-up must target the trusted origin literally");
    assert.equal(url.pathname, "/onboarding/find-footage");
  });

  it("accepts same-origin protocol-relative Locations and reconstructs them", () => {
    for (const location of ["//127.0.0.1:3000/api/invite/clear?next=%2Fx", "//localhost:3000/api/invite/clear?next=%2Fx"]) {
      const url = resolveSameOriginRedirect(location, BASE);
      assert.equal(url.origin, BASE, location);
      assert.equal(url.pathname, "/api/invite/clear");
      assert.equal(url.searchParams.get("next"), "/x");
    }
  });

  it("drops fragments and never re-parses a double-slash path as authority", () => {
    const url = resolveSameOriginRedirect(`${BASE}//evil.example/x#frag`, BASE);
    assert.equal(url.origin, BASE);
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.hash, "");
  });

  it("handles a localhost base the same way", () => {
    const url = resolveSameOriginRedirect("http://127.0.0.1:3000/a", "http://localhost:3000");
    assert.equal(url.origin, "http://localhost:3000");
  });

  it("recognizes redirect statuses", () => {
    for (const s of [301, 302, 303, 307, 308]) assert.ok(isRedirectStatus(s));
    for (const s of [200, 304, 400, 500]) assert.ok(!isRedirectStatus(s));
  });
});

describe("cookie forwarding is gated by validation (mocked fetch)", () => {
  async function followWithCookie(
    location: string,
    fetchImpl: (url: string, init: { headers: Record<string, string> }) => Promise<void>,
  ) {
    // Same ordering as invite-http: validate first, then attach the cookie.
    const safe = resolveSameOriginRedirect(location, BASE);
    await fetchImpl(safe.toString(), { headers: { Cookie: "sb-auth=secret" } });
  }

  it("never calls fetch for a malicious Location", async () => {
    const calls: string[] = [];
    for (const location of ["https://evil.example/x", "//evil.example/x", "http://127.0.0.1:9999/x"]) {
      await assert.rejects(
        followWithCookie(location, async (url) => {
          calls.push(url);
        }),
        UnsafeRedirectError,
      );
    }
    assert.deepEqual(calls, [], "cookie must not be sent anywhere");
  });

  it("sends the cookie only to the trusted origin for a valid Location", async () => {
    const calls: Array<{ url: string; cookie: string }> = [];
    await followWithCookie("http://localhost:3000/api/invite/clear?next=%2Fx", async (url, init) => {
      calls.push({ url, cookie: init.headers.Cookie! });
    });
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0]!.url).origin, BASE);
  });
});

describe("invite-http integration source keeps the guard on every cookie-forwarding hop", () => {
  const source = readFileSync(new URL("./invite-http.integration.mts", import.meta.url), "utf8");

  it("imports the guard", () => {
    assert.match(source, /from "\.\/lib\/same-origin-redirect\.ts"/);
  });

  it("does not fetch raw Location-derived URLs", () => {
    assert.doesNotMatch(source, /fetch\(\s*loc\.toString\(\)/);
    assert.doesNotMatch(source, /fetch\(\s*followLoc\.toString\(\)/);
  });

  it("validates each followed hop before the authenticated fetch", () => {
    const hops = [...source.matchAll(/resolveSameOriginRedirect\(/g)];
    assert.ok(hops.length >= 2, `expected >=2 guarded hops, got ${hops.length}`);
    for (const name of ["safeClear", "safeFollow"]) {
      const guard = source.indexOf(`const ${name} = resolveSameOriginRedirect(`);
      const use = source.indexOf(`fetch(${name}.toString()`);
      assert.ok(guard > 0 && use > guard, `${name} must be validated before use`);
    }
  });

  it("validates the guest claim redirect with the guard, not a literal origin compare", () => {
    const claimFetch = source.indexOf("/api/invite/${encodeURIComponent(rawToken)}`, {");
    const guard = source.indexOf(
      'const redirected = resolveSameOriginRedirect(claim.headers.get("location"), base);',
    );
    assert.ok(claimFetch > 0 && guard > claimFetch, "claim redirect must go through resolveSameOriginRedirect");
    assert.doesNotMatch(source, /redirected\.origin,\s*new URL\(base\)\.origin/);
    const after = source.slice(guard);
    assert.match(after, /redirected\.pathname, "\/beaches\/rincon"/);
    assert.match(after, /redirected\.searchParams\.get\("captureDate"\), "2028-09-01"/);
    assert.match(after, /bh_invite_hash=;\[\^,\]\*max-age=0/);
    assert.match(after, /revokedLoc\.pathname, "\/invite\/invalid"/);
    const hops = [...source.matchAll(/resolveSameOriginRedirect\(/g)];
    assert.equal(
      hops.length,
      4,
      `expected claim + revoked claim + 2 cookie-forwarding hops, got ${hops.length}`,
    );
  });

  it("checks the revoked claim's redirect status and validates its Location with the guard", () => {
    const revokedFetch = source.indexOf("const revoked = await fetch(");
    assert.ok(revokedFetch > 0, "revoked claim fetch missing");
    const after = source.slice(revokedFetch);
    const status = after.indexOf(
      "revoked.status === 307 || revoked.status === 302 || revoked.status === 303",
    );
    const guard = after.indexOf(
      'const revokedLoc = resolveSameOriginRedirect(revoked.headers.get("location"), base);',
    );
    const path = after.indexOf('assert.equal(revokedLoc.pathname, "/invite/invalid");');
    assert.ok(status > 0, "revoked claim must assert an accepted redirect status");
    assert.ok(guard > status, "revoked Location must go through resolveSameOriginRedirect");
    assert.ok(path > guard, "revoked claim must still land on /invite/invalid");
    assert.doesNotMatch(source, /const revokedLoc = new URL\(/);
  });

  it("preserves the original origin-check assertions", () => {
    assert.match(source, /keeps invite clear redirects on the BeachHero origin/);
    assert.match(source, /left BeachHero origin/);
    assert.match(source, /"\/\/evil\.example"/);
  });
});
