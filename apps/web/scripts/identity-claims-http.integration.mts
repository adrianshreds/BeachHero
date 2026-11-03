/** HERO-17 private reviewer preview; needs local Supabase + running Next server. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createServerClient } from "@supabase/ssr";
import { localAnonKey, localSupabaseUrl } from "./lib/supabase-test.ts";
import { assertSuccess, createClaimsContext } from "./lib/identity-claims-fixtures.ts";

const base = process.env.CLAIMS_HTTP_BASE_URL?.replace(/\/$/, "");

async function cookieHeader(user: { email: string; password: string }) {
  const jar = new Map<string, string>();
  const client = createServerClient(localSupabaseUrl, localAnonKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const { name, value } of cookies) jar.set(name, value); },
    },
  });
  assertSuccess(await client.auth.signInWithPassword(user));
  assert.ok(jar.size, "authenticated HTTP requests need session cookies");
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

describe("HERO-17 private claim review media", { skip: !base }, () => {
  it("streams only to the owner or an independent dispute moderator without exposing storage URLs", async () => {
    const ctx = await createClaimsContext();
    try {
      const fixture = await ctx.candidate();
      const claimId = await ctx.request(fixture.candidateId);
      const cookies = await Promise.all([ctx.surfer, ctx.photo, ctx.other, ctx.moderator].map(cookieHeader));
      const [surferCookie, photoCookie, otherCookie, moderatorCookie] = cookies;
      const get = (id: string, cookie?: string) => fetch(`${base}/api/claims/${id}/content`, {
        redirect: "manual", headers: cookie ? { cookie } : {},
      });
      assert.equal((await get(claimId)).status, 401);
      for (const cookie of [surferCookie, otherCookie, moderatorCookie]) {
        assert.equal((await get(claimId, cookie)).status, 404, "pending claim media is private to its owning photographer");
      }
      assert.equal((await get(randomUUID(), photoCookie)).status, 404);
      assert.equal((await get("invalid-id", photoCookie)).status, 404);
      const preview = await get(claimId, photoCookie);
      assert.equal(preview.status, 200);
      assert.match(preview.headers.get("cache-control") ?? "", /private/);
      assert.match(preview.headers.get("cache-control") ?? "", /no-store/);
      assert.equal(preview.headers.get("x-content-type-options"), "nosniff");
      assert.match(preview.headers.get("content-type") ?? "", /image\/jpeg/);
      assert.equal(preview.headers.get("location"), null);
      assert.deepEqual(Buffer.from(await preview.arrayBuffer()), fixture.bytes);
      assert.ok(!JSON.stringify([...preview.headers]).includes(fixture.path), "headers must not expose private storage path");

      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", {
        p_claim_id: claimId, p_action: "approve", p_note: "Recognized independent board details.", p_verification_method: "recognized_details",
      }));
      assert.equal((await get(claimId, moderatorCookie)).status, 404);
      assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", {
        p_claim_id: claimId, p_action: "dispute", p_note: "Review conflicting board detail.",
      }));
      const moderatorPreview = await get(claimId, moderatorCookie);
      assert.equal(moderatorPreview.status, 200);
      assert.deepEqual(Buffer.from(await moderatorPreview.arrayBuffer()), fixture.bytes);
      assert.equal((await get(claimId, surferCookie)).status, 404, "surfer moderator must not access own claim as a reviewer");
      assertSuccess(await ctx.moderator.client.rpc("transition_identity_claim", {
        p_claim_id: claimId, p_action: "resolve_rejected", p_note: "Independent review finds another person.",
      }));
      assert.equal((await get(claimId, moderatorCookie)).status, 404, "moderator access must end after dispute resolution");
      assert.equal((await get(claimId, photoCookie)).status, 200);
      assertSuccess(await ctx.admin.from("media_assets").update({ moderation_status: "removed" }).eq("id", fixture.mediaId));
      assert.equal((await get(claimId, photoCookie)).status, 404, "removed media must not be streamed");
    } finally {
      await ctx.cleanup();
    }
  });
});
