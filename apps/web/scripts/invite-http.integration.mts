/**
 * HTTP invite claim + stale cookie cleanup (Route Handler cookie boundary).
 *
 * Requires a running Next.js app + local Supabase:
 *   INVITE_HTTP_BASE_URL=http://127.0.0.1:3000 npm run test:invite-http
 *
 * Skips when INVITE_HTTP_BASE_URL is unset so offline CI smoke stays green.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createServerClient } from "@supabase/ssr";
import {
  createSignedInTestUser,
  createServiceClient,
  getBeachBySlug,
  localAnonKey,
  localSupabaseUrl,
} from "./lib/supabase-test.ts";
import { resolveSameOriginRedirect } from "./lib/same-origin-redirect.ts";

const base = process.env.INVITE_HTTP_BASE_URL?.replace(/\/$/, "");

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function allSetCookies(res: Response): string {
  return (
    res.headers.getSetCookie?.().join(", ") ??
    res.headers.get("set-cookie") ??
    ""
  );
}

async function authCookieHeader(email: string, password: string): Promise<string> {
  const jar = new Map<string, string>();
  const client = createServerClient(localSupabaseUrl, localAnonKey, {
    cookies: {
      getAll() {
        return [...jar.entries()].map(([name, value]) => ({ name, value }));
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          jar.set(name, value);
        }
      },
    },
  });
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  assert.ok(jar.size > 0, "expected supabase auth cookies");
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function seedInviteToken(options: {
  label: string;
  /** When true, expires_at is in the past but after created_at (check constraint). */
  expired?: boolean;
  status?: "active" | "revoked";
}): Promise<{
  rawToken: string;
  tokenHash: string;
  tokenId: string;
  photoUserId: string;
}> {
  const photo = await createSignedInTestUser({
    label: options.label,
    roles: ["photographer"],
    displayName: "HTTP Photo",
  });
  const admin = createServiceClient();
  const beach = await getBeachBySlug(admin, "rincon");
  const dropId = randomUUID();
  const rawToken = `httptok_${randomUUID().replaceAll("-", "").slice(0, 18)}`;
  const tokenHash = sha256Hex(rawToken);
  const tokenId = randomUUID();
  const createdAt = options.expired
    ? new Date(Date.now() - 2 * 86400000).toISOString()
    : new Date().toISOString();
  const expiresAt = options.expired
    ? new Date(Date.now() - 86400000).toISOString()
    : new Date(Date.now() + 7 * 86400000).toISOString();

  assert.equal(
    (
      await admin.from("surf_drops").insert({
        id: dropId,
        photographer_id: photo.userId,
        beach_id: beach.id,
        title: "HTTP Invite Drop",
        capture_start_at: "2028-09-01T16:00:00.000Z",
        capture_end_at: "2028-09-01T18:00:00.000Z",
        capture_local_date: "2028-09-01",
        status: "ready",
      })
    ).error,
    null,
  );
  assert.equal(
    (
      await admin.from("referral_tokens").insert({
        id: tokenId,
        token_hash: tokenHash,
        photographer_id: photo.userId,
        beach_id: beach.id,
        surf_drop_id: dropId,
        prefill_local_date: "2028-09-01",
        status: options.status ?? "active",
        created_at: createdAt,
        expires_at: expiresAt,
        revoked_at:
          options.status === "revoked" ? new Date().toISOString() : null,
      })
    ).error,
    null,
  );

  return { rawToken, tokenHash, tokenId, photoUserId: photo.userId };
}

describe("HERO-24 invite HTTP claim journey", { skip: !base }, () => {
  it("sets hash-only cookie, preserves OTP next, rejects revoked tokens", async () => {
    assert.ok(base);
    const { rawToken, tokenHash, tokenId } = await seedInviteToken({
      label: "hero24-http-photo",
    });
    const admin = createServiceClient();

    const claim = await fetch(`${base}/api/invite/${encodeURIComponent(rawToken)}`, {
      redirect: "manual",
      headers: { Accept: "text/html" },
    });
    assert.ok(
      claim.status === 307 || claim.status === 302 || claim.status === 303,
      `expected redirect, got ${claim.status}`,
    );
    // Same-origin check through the shared guard: it throws on any other
    // scheme, port or host, and accepts the 127.0.0.1/localhost alias that
    // Next.js may write into Location. A literal origin compare does not.
    const redirected = resolveSameOriginRedirect(claim.headers.get("location"), base);
    // Simple MVP: a valid invite opens public discovery for its beach and
    // date, never sign-in into deferred find-footage matching.
    assert.equal(redirected.pathname, "/beaches/rincon");
    assert.equal(redirected.searchParams.get("captureDate"), "2028-09-01");
    assert.ok(!redirected.searchParams.has("next"));

    const setCookie = allSetCookies(claim);
    assert.match(
      setCookie,
      /bh_invite_hash=;[^,]*max-age=0/i,
      `valid invite must expire, not store, the invite hash: ${setCookie}`,
    );
    assert.ok(!setCookie.includes(tokenHash), "must not store the token hash");
    assert.ok(
      !setCookie.includes("referralTokenId"),
      "must not set JSON provenance cookie fields",
    );

    // Page entry hands off to the claim handler. With cacheComponents/PPR,
    // Server Component redirect() may stream as 200 + NEXT_REDIRECT / meta
    // refresh instead of an HTTP Location header; both are acceptable.
    const page = await fetch(`${base}/invite/${encodeURIComponent(rawToken)}`, {
      redirect: "manual",
      headers: { Accept: "text/html" },
    });
    const claimPath = `/api/invite/${encodeURIComponent(rawToken)}`;
    if (page.status === 307 || page.status === 302 || page.status === 303) {
      const pageLoc = new URL(page.headers.get("location") ?? "", base);
      assert.equal(pageLoc.pathname, claimPath);
    } else {
      assert.equal(page.status, 200, `invite page unexpected status ${page.status}`);
      const body = await page.text();
      assert.ok(
        body.includes(`NEXT_REDIRECT;replace;${claimPath};`) ||
          body.includes(`url=${claimPath}`),
        "invite page must redirect into the claim Route Handler",
      );
    }

    assert.equal(
      (
        await admin
          .from("referral_tokens")
          .update({ status: "revoked", revoked_at: new Date().toISOString() })
          .eq("id", tokenId)
      ).error,
      null,
    );
    const revoked = await fetch(
      `${base}/api/invite/${encodeURIComponent(rawToken)}`,
      { redirect: "manual", headers: { Accept: "text/html" } },
    );
    assert.ok(
      revoked.status === 307 || revoked.status === 302 || revoked.status === 303,
      `revoked invite expected redirect, got ${revoked.status}`,
    );
    // Same guard as the valid claim: rejects any other scheme, port or host.
    const revokedLoc = resolveSameOriginRedirect(revoked.headers.get("location"), base);
    assert.equal(revokedLoc.pathname, "/invite/invalid");
  });

  it("clears revoked, expired, and malformed cookies without crashing onboarding", async () => {
    assert.ok(base);
    const admin = createServiceClient();
    const surfer = await createSignedInTestUser({
      label: "hero24-http-stale",
      roles: ["surfer"],
      displayName: "Stale Cookie Surfer",
    });
    const authCookie = await authCookieHeader(surfer.email, surfer.password);

    const revokedSeed = await seedInviteToken({
      label: "hero24-http-revoked",
      status: "active",
    });
    assert.equal(
      (
        await admin
          .from("referral_tokens")
          .update({
            status: "revoked",
            revoked_at: new Date().toISOString(),
          })
          .eq("id", revokedSeed.tokenId)
      ).error,
      null,
    );
    const expiredSeed = await seedInviteToken({
      label: "hero24-http-expired",
      expired: true,
    });

    const cases = [
      { name: "malformed", cookie: "bh_invite_hash=not-a-sha256-hex" },
      { name: "revoked", cookie: `bh_invite_hash=${revokedSeed.tokenHash}` },
      { name: "expired", cookie: `bh_invite_hash=${expiredSeed.tokenHash}` },
    ] as const;

    for (const testCase of cases) {
      assert.ok(testCase.cookie, `${testCase.name} cookie missing`);

      // Route Handler cleanup is the supported mutation boundary.
      const clear = await fetch(
        `${base}/api/invite/clear?next=${encodeURIComponent("/onboarding/find-footage")}`,
        {
          redirect: "manual",
          headers: {
            Accept: "text/html",
            Cookie: testCase.cookie,
          },
        },
      );
      assert.ok(
        clear.status === 307 || clear.status === 302 || clear.status === 303,
        `${testCase.name} clear expected redirect, got ${clear.status}`,
      );
      const clearLoc = new URL(clear.headers.get("location") ?? "", base);
      assert.equal(clearLoc.pathname, "/onboarding/find-footage");
      const cleared = allSetCookies(clear);
      assert.ok(
        /bh_invite_hash=([^;]*);.*Max-Age=0/i.test(cleared) ||
          /bh_invite_hash=;/i.test(cleared) ||
          /bh_invite_hash=([^;]*);.*max-age=0/i.test(cleared),
        `${testCase.name} clear must expire bh_invite_hash: ${cleared}`,
      );

      // Authenticated onboarding with a stale cookie must not 500.
      // Prefer redirect into the clear Route Handler; a prompt page is also OK.
      let onboard = await fetch(`${base}/onboarding/find-footage`, {
        redirect: "manual",
        headers: {
          Accept: "text/html",
          Cookie: `${authCookie}; ${testCase.cookie}`,
        },
      });
      assert.notEqual(
        onboard.status,
        500,
        `${testCase.name} onboarding must not crash (${onboard.status})`,
      );

      // Follow one clear redirect if present.
      if (
        onboard.status === 307 ||
        onboard.status === 302 ||
        onboard.status === 303
      ) {
        const loc = new URL(onboard.headers.get("location") ?? "", base);
        assert.ok(
          loc.pathname === "/api/invite/clear" ||
            loc.pathname === "/sign-in" ||
            loc.pathname === "/onboarding/find-footage" ||
            loc.pathname === "/onboarding/role",
          `${testCase.name} unexpected redirect ${loc.pathname}`,
        );
        if (loc.pathname === "/api/invite/clear") {
          // Validate same-origin BEFORE forwarding the auth cookie.
          const safeClear = resolveSameOriginRedirect(
            onboard.headers.get("location"),
            base,
          );
          const clearedFollow = await fetch(safeClear.toString(), {
            redirect: "manual",
            headers: {
              Accept: "text/html",
              Cookie: authCookie,
            },
          });
          assert.notEqual(clearedFollow.status, 500);
          const followLoc = new URL(
            clearedFollow.headers.get("location") ?? "",
            base,
          );
          assert.equal(followLoc.pathname, "/onboarding/find-footage");
          // Validate same-origin BEFORE forwarding the auth cookie.
          const safeFollow = resolveSameOriginRedirect(
            clearedFollow.headers.get("location"),
            base,
          );
          onboard = await fetch(safeFollow.toString(), {
            redirect: "manual",
            headers: {
              Accept: "text/html",
              Cookie: authCookie,
            },
          });
        }
      }

      if (onboard.status === 200) {
        const body = await onboard.text();
        assert.doesNotMatch(body, /Application error|Internal Server Error/i);
        assert.ok(
          /Find footage from your last surf/i.test(body) ||
            /NEXT_REDIRECT;replace;\/api\/invite\/clear/i.test(body) ||
            /url=%2Fapi%2Finvite%2Fclear/i.test(body),
          `${testCase.name} expected prompt or clear redirect handoff`,
        );
      } else {
        assert.ok(
          onboard.status === 307 ||
            onboard.status === 302 ||
            onboard.status === 303,
          `${testCase.name} unexpected status ${onboard.status}`,
        );
      }
    }
  });

  it("keeps invite clear redirects on the BeachHero origin", async () => {
    assert.ok(base);
    const expectedOrigin = new URL(base).origin;
    const loopback = new Set(["127.0.0.1", "localhost"]);

    const cases = [
      {
        name: "valid beach step",
        next: "/onboarding/find-footage/beach",
        expectPath: "/onboarding/find-footage/beach",
      },
      {
        name: "backslash authority",
        next: "/\\evil.example",
        expectPath: "/onboarding/find-footage",
      },
      {
        name: "protocol-relative",
        next: "//evil.example",
        expectPath: "/onboarding/find-footage",
      },
      {
        name: "encoded backslash",
        next: "/%5cevil.example",
        expectPath: "/onboarding/find-footage",
      },
      {
        name: "absolute external",
        next: "https://evil.example/phish",
        expectPath: "/onboarding/find-footage",
      },
    ] as const;

    for (const testCase of cases) {
      const res = await fetch(
        `${base}/api/invite/clear?next=${encodeURIComponent(testCase.next)}`,
        { redirect: "manual", headers: { Accept: "text/html" } },
      );
      assert.ok(
        res.status === 307 || res.status === 302 || res.status === 303,
        `${testCase.name} expected redirect, got ${res.status}`,
      );
      const location = res.headers.get("location");
      assert.ok(location, `${testCase.name} missing Location`);
      const dest = new URL(location, base);
      const normalizedDestination = new URL(dest);
      const expected = new URL(expectedOrigin);
      // Next.js may normalize 127.0.0.1 to localhost; scheme and port must match.
      if (loopback.has(expected.hostname) && loopback.has(dest.hostname)) {
        normalizedDestination.hostname = expected.hostname;
      }
      assert.equal(
        normalizedDestination.origin,
        expectedOrigin,
        `${testCase.name} left BeachHero origin: ${location}`,
      );
      assert.equal(
        dest.pathname,
        testCase.expectPath,
        `${testCase.name} unexpected path ${dest.pathname}`,
      );
      assert.notEqual(dest.hostname, "evil.example", testCase.name);
    }
  });
});
