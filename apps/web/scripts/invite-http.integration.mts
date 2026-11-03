/**
 * HTTP invite claim journey (Route Handler cookie boundary).
 *
 * Requires a running Next.js app + local Supabase:
 *   INVITE_HTTP_BASE_URL=http://127.0.0.1:3000 npm run test:invite-http
 *
 * Skips when INVITE_HTTP_BASE_URL is unset so offline CI smoke stays green.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  createSignedInTestUser,
  createServiceClient,
  getBeachBySlug,
} from "./lib/supabase-test.ts";

const base = process.env.INVITE_HTTP_BASE_URL?.replace(/\/$/, "");

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function cookieValue(setCookie: string | null, name: string): string | null {
  if (!setCookie) return null;
  // Node fetch may join multiple Set-Cookie with comma; scan for name=
  const parts = setCookie.split(/,(?=\s*[^;=]+=)/);
  for (const part of parts) {
    const match = part.trim().match(new RegExp(`^${name}=([^;]+)`));
    if (match) return decodeURIComponent(match[1]!);
  }
  return null;
}

describe("HERO-24 invite HTTP claim journey", { skip: !base }, () => {
  it("sets hash-only cookie, preserves OTP next, rejects revoked tokens", async () => {
    assert.ok(base);
    const photo = await createSignedInTestUser({
      label: "hero24-http-photo",
      roles: ["photographer"],
      displayName: "HTTP Photo",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");
    const dropId = randomUUID();
    const rawToken = `httptok_${randomUUID().replaceAll("-", "").slice(0, 18)}`;
    const tokenHash = sha256Hex(rawToken);
    const tokenId = randomUUID();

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
          status: "active",
          expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        })
      ).error,
      null,
    );

    const claim = await fetch(`${base}/api/invite/${encodeURIComponent(rawToken)}`, {
      redirect: "manual",
      headers: { Accept: "text/html" },
    });
    assert.ok(
      claim.status === 307 || claim.status === 302 || claim.status === 303,
      `expected redirect, got ${claim.status}`,
    );
    const location = claim.headers.get("location") ?? "";
    const redirected = new URL(location, base);
    assert.equal(redirected.pathname, "/sign-in");
    assert.equal(redirected.searchParams.get("next"), "/onboarding/find-footage");

    const setCookie =
      claim.headers.getSetCookie?.().join(", ") ??
      claim.headers.get("set-cookie");
    const hashCookie = cookieValue(setCookie, "bh_invite_hash");
    assert.equal(hashCookie, tokenHash);
    assert.ok(
      !setCookie?.includes("referralTokenId"),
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

    // Revoke → claim clears/does not grant prefill.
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
    const revokedLoc = new URL(revoked.headers.get("location") ?? "", base);
    assert.equal(revokedLoc.pathname, "/invite/invalid");
  });
});
