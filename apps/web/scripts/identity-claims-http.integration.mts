/** HERO-17 private reviewer preview + claim page ACLs; needs local Supabase + running Next server. */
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

async function getPage(path: string, cookie?: string) {
  return fetch(`${base}${path}`, {
    redirect: "manual",
    headers: cookie ? { cookie, accept: "text/html" } : { accept: "text/html" },
  });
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

  it("exposes surfer → photographer → moderator claim pages with the right actions", async () => {
    // Cookie sessions here use the local password fixture helper. Browser OTP coverage is
    // `npm run test:identity-claims-browser` (system Playwright); do not treat this HTTP
    // suite as OTP E2E proof.
    const ctx = await createClaimsContext();
    try {
      const fixture = await ctx.candidate();
      const cookies = await Promise.all([ctx.surfer, ctx.photo, ctx.other, ctx.moderator].map(cookieHeader));
      const [surferCookie, photoCookie, otherCookie, moderatorCookie] = cookies;

      const anonFootage = await getPage(`/app/footage/${fixture.candidateId}`);
      assert.ok([307, 308, 302].includes(anonFootage.status), "anonymous footage detail must redirect to sign-in");

      const footage = await getPage(`/app/footage/${fixture.candidateId}`, surferCookie);
      assert.equal(footage.status, 200);
      const footageHtml = await footage.text();
      assert.match(footageHtml, /That'?s me|Is that you/i);
      assert.match(footageHtml, /name="candidate_id"/);
      assert.match(footageHtml, new RegExp(fixture.candidateId));

      const claimId = await ctx.request(fixture.candidateId);

      const surferClaim = await getPage(`/app/claims/${claimId}`, surferCookie);
      assert.equal(surferClaim.status, 200);
      assert.match(await surferClaim.text(), /Pending review|Claim history/i);

      const photoClaim = await getPage(`/studio/claims/${claimId}`, photoCookie);
      assert.equal(photoClaim.status, 200);
      const photoHtml = await photoClaim.text();
      assert.match(photoHtml, /Approve this claim/);
      assert.match(photoHtml, /name="action" value="approve"/);
      assert.match(photoHtml, /independent_verification/);

      const strangerClaim = await getPage(`/studio/claims/${claimId}`, otherCookie);
      assert.equal(strangerClaim.status, 200);
      assert.match(await strangerClaim.text(), /Claim unavailable|not found/i);

      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", {
        p_claim_id: claimId,
        p_action: "approve",
        p_note: "Recognized board and leash in the original capture.",
        p_verification_method: "recognized_details",
      }));
      assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", {
        p_claim_id: claimId,
        p_action: "dispute",
        p_note: "Please re-check identifying details against the capture.",
      }));

      const modBefore = await getPage(`/mod/disputes/${claimId}`, moderatorCookie);
      assert.equal(modBefore.status, 200);
      const modHtml = await modBefore.text();
      assert.match(modHtml, /Resolve and approve|Resolve as approved/i);
      assert.match(modHtml, /name="action" value="resolve_approved"/);

      const participantMod = await getPage(`/mod/disputes/${claimId}`, surferCookie);
      assert.equal(participantMod.status, 200);
      const participantHtml = await participantMod.text();
      assert.match(participantHtml, /Another moderator must resolve|participant/i);
      assert.doesNotMatch(participantHtml, /name="action" value="resolve_approved"/);

      assertSuccess(await ctx.moderator.client.rpc("transition_identity_claim", {
        p_claim_id: claimId,
        p_action: "resolve_approved",
        p_note: "Independent confirmation matches the capture details.",
        p_verification_method: "direct_confirmation",
      }));
      assert.equal((await ctx.claim(claimId)).status, "approved");
      assert.equal((await ctx.activePoints(fixture.localDate)).length, 1);
    } finally {
      await ctx.cleanup();
    }
  });
});
