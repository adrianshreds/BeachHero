/** Authenticated PostgREST security + race regressions for HERO-17. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { createAnonClient } from "./lib/supabase-test.ts";
import { assertDenied, assertSuccess, createClaimsContext, type ClaimsContext } from "./lib/identity-claims-fixtures.ts";

function decision(claimId: string, action = "approve", note: string | null = "Recognized the board, leash and wetsuit in my original capture.", method: string | null = "recognized_details") {
  return { p_claim_id: claimId, p_action: action, p_note: note, p_verification_method: method };
}

describe("HERO-17 independent identity claims", () => {
  let ctx: ClaimsContext;
  before(async () => { ctx = await createClaimsContext(); });
  after(async () => { if (ctx) await ctx.cleanup(); });

  it("requires explicit action, creates one pending claim under concurrency, and leaves SurfHero unchanged", async () => {
    const fixture = await ctx.candidate();
    const standingsBefore = await ctx.admin.from("surfhero_monthly_standings").select("*").eq("surfer_id", ctx.surfer.userId);
    const sessionsBefore = await ctx.admin.from("surf_sessions").select("*").eq("surfer_id", ctx.surfer.userId);
    assertSuccess(standingsBefore);
    assertSuccess(sessionsBefore);
    const before = await ctx.admin.from("identity_claims").select("id").eq("media_asset_id", fixture.mediaId);
    assertSuccess(before);
    assert.deepEqual(before.data, [], "a candidate alone must never claim identity");
    assert.deepEqual(await ctx.activePoints(fixture.localDate), []);

    const results = await Promise.all(Array.from({ length: 8 }, () => ctx.surfer.client.rpc("request_identity_claim", {
      p_candidate_id: fixture.candidateId, p_surfer_message: "Blue board, red leash",
    })));
    for (const result of results) assertSuccess(result);
    const ids = new Set(results.map((result) => result.data));
    assert.equal(ids.size, 1, "concurrent requests must return one canonical claim");
    const claimId = results[0].data as string;
    const row = await ctx.claim(claimId);
    assert.equal(row.status, "requested");
    assert.equal(row.surfer_id, ctx.surfer.userId);
    assert.equal(row.photographer_id, ctx.photo.userId);
    assert.equal(row.media_asset_id, fixture.mediaId);
    assert.equal(row.candidate_id, fixture.candidateId);
    assert.equal(row.verified_by, null);
    assert.equal(row.verified_at, null);
    assert.equal(row.verification_method, null);
    assert.equal(await ctx.request(fixture.candidateId), claimId);
    const all = await ctx.admin.from("identity_claims").select("id").eq("media_asset_id", fixture.mediaId);
    assertSuccess(all);
    assert.equal(all.data?.length, 1);
    const events = await ctx.admin.from("identity_claim_events").select("*").eq("claim_id", claimId);
    assertSuccess(events);
    assert.equal(events.data?.length, 1, "retries must not generate extra audit events");
    assert.equal(events.data![0].actor_id, ctx.surfer.userId);
    assert.equal(events.data![0].to_status, "requested");
    assert.deepEqual(await ctx.activePoints(fixture.localDate), []);
    assert.deepEqual((await ctx.admin.from("surfhero_monthly_standings").select("*").eq("surfer_id", ctx.surfer.userId)).data, standingsBefore.data);
    assert.deepEqual((await ctx.admin.from("surf_sessions").select("*").eq("surfer_id", ctx.surfer.userId)).data, sessionsBefore.data);
  });

  it("denies anonymous, cross-account, pending, withdrawn, unconsented and unavailable candidate claims", async () => {
    const good = await ctx.candidate();
    for (const [label, client] of [["anonymous", createAnonClient()], ["other surfer", ctx.other.client], ["photographer", ctx.photo.client], ["moderator", ctx.moderator.client]] as const) {
      assertDenied(await client.rpc("request_identity_claim", { p_candidate_id: good.candidateId }), label);
    }
    for (const options of [
      { authorization: "pending_auth" as const },
      { authorization: "withdrawn" as const },
      { consent: false },
      { authorizedAt: null },
      { mediaStatus: "uploading" as const },
      { surferId: ctx.other.userId },
    ]) {
      const fixture = await ctx.candidate(options);
      assertDenied(await ctx.surfer.client.rpc("request_identity_claim", { p_candidate_id: fixture.candidateId }), JSON.stringify(options));
      assert.deepEqual(await ctx.activePoints(fixture.localDate), []);
    }
    // Defense in depth: even a trusted fixture cannot mismatch candidate/search ownership.
    assertDenied(await ctx.admin.from("footage_candidates").insert({
      surfer_id: ctx.other.userId, media_asset_id: good.mediaId,
      search_request_id: good.searchId, authorization_status: "visible_to_surfer", authorized_at: new Date().toISOString(),
    }).select(), "candidate/search mismatch");
    assertDenied(await ctx.surfer.client.rpc("request_identity_claim", { p_candidate_id: randomUUID() }), "unknown candidate");
    assertSuccess(await ctx.admin.from("profiles").update({ matching_opt_in: false }).eq("id", ctx.surfer.userId));
    assertDenied(await ctx.surfer.client.rpc("request_identity_claim", { p_candidate_id: good.candidateId }), "matching consent withdrawn");
    assertSuccess(await ctx.admin.from("profiles").update({ matching_opt_in: true }).eq("id", ctx.surfer.userId));
  });

  it("requires independent evidence and prevents raw mutations or self-review even with moderator roles", async () => {
    const fixture = await ctx.candidate();
    const claimId = await ctx.request(fixture.candidateId);
    for (const client of [ctx.surfer.client, ctx.photo.client, ctx.other.client, ctx.moderator.client]) {
      assertDenied(await client.from("identity_claims").insert({
        surfer_id: ctx.surfer.userId, photographer_id: ctx.photo.userId,
        media_asset_id: fixture.mediaId, candidate_id: fixture.candidateId, status: "approved",
      }).select(), "raw insert");
      assertDenied(await client.from("identity_claims").update({ status: "approved" }).eq("id", claimId).select(), "raw update");
      assertDenied(await client.from("identity_claims").delete().eq("id", claimId).select(), "raw delete");
      assertDenied(await client.from("identity_claim_events").insert({
        claim_id: claimId, actor_id: ctx.photo.userId, action: "approve", from_status: "requested", to_status: "approved",
      }).select(), "raw audit insert");
      assertDenied(await client.from("identity_claim_events").update({ note: "forged" }).eq("claim_id", claimId).select(), "raw audit update");
      assertDenied(await client.from("identity_claim_events").delete().eq("claim_id", claimId).select(), "raw audit delete");
    }
    for (const [label, client] of [["surfer also moderator", ctx.surfer.client], ["unrelated photographer", ctx.other.client], ["moderator before dispute", ctx.moderator.client], ["anonymous", createAnonClient()]] as const) {
      assertDenied(await client.rpc("transition_identity_claim", decision(claimId)), label);
    }
    for (const args of [decision(claimId, "approve", null), decision(claimId, "approve", "   "), decision(claimId, "approve", "evidence", null), decision(claimId, "approve", "referral only", "referral"), decision(claimId, "reject", " ", null), decision(claimId, "unknown_action")]) {
      assertDenied(await ctx.photo.client.rpc("transition_identity_claim", args), "invalid decision evidence/action");
    }
    assert.equal((await ctx.claim(claimId)).status, "requested");
    assert.deepEqual(await ctx.activePoints(fixture.localDate), []);
    const result = await ctx.photo.client.rpc("transition_identity_claim", decision(claimId));
    assertSuccess(result);
    assert.equal(result.data, claimId);
    const approved = await ctx.claim(claimId);
    assert.equal(approved.status, "approved");
    assert.equal(approved.verified_by, ctx.photo.userId);
    assert.equal(approved.verification_method, "recognized_details");
    assert.ok(approved.verified_at);
    assert.equal((await ctx.activePoints(fixture.localDate)).length, 1);
    assertDenied(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId)), "repeat approval");
    assert.equal(await ctx.request(fixture.candidateId), claimId, "approved claims remain canonical");
    assert.equal((await ctx.activePoints(fixture.localDate)).length, 1);
  });

  it("keeps rejected claims uncredited, removes disputed credit, and requires an independent moderator", async () => {
    const fixture = await ctx.candidate();
    const claimId = await ctx.request(fixture.candidateId);
    assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId, "reject", "Board markings do not match my capture.", null)));
    assert.equal((await ctx.claim(claimId)).status, "rejected");
    assert.deepEqual(await ctx.activePoints(fixture.localDate), []);
    assert.equal(await ctx.request(fixture.candidateId), claimId, "rejection cannot be bypassed with a new request");
    assertDenied(await ctx.surfer.client.rpc("transition_identity_claim", decision(claimId, "dispute", " ", null)), "empty dispute reason");
    assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", decision(claimId, "dispute", "I can supply the original board detail for review.", null)));
    for (const client of [ctx.surfer.client, ctx.photo.client, ctx.other.client]) {
      assertDenied(await client.rpc("transition_identity_claim", decision(claimId, "resolve_approved")), "participant/nonmoderator resolution");
    }
    assertDenied(await ctx.moderator.client.rpc("transition_identity_claim", decision(claimId, "resolve_approved", "referral alone", "referral")), "unverified moderator resolution");
    assertSuccess(await ctx.moderator.client.rpc("transition_identity_claim", decision(claimId, "resolve_approved", "Independent confirmation from the photographer and original board detail.", "direct_confirmation")));
    assert.equal((await ctx.claim(claimId)).status, "approved");
    assert.equal((await ctx.claim(claimId)).verified_by, ctx.moderator.userId);
    assert.equal((await ctx.activePoints(fixture.localDate)).length, 1);
    assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", decision(claimId, "dispute", "The attribution now appears incorrect.", null)));
    assert.equal((await ctx.claim(claimId)).status, "disputed");
    assert.deepEqual(await ctx.activePoints(fixture.localDate), [], "disputed identities must not remain credited");
    assertSuccess(await ctx.moderator.client.rpc("transition_identity_claim", decision(claimId, "resolve_rejected", "Original capture establishes a different person.", null)));
    assert.equal((await ctx.claim(claimId)).status, "rejected");
    assert.deepEqual(await ctx.activePoints(fixture.localDate), []);
  });

  it("makes revocation terminal and never awards multiple points for the same unique connection", async () => {
    const fixture = await ctx.candidate();
    const second = await ctx.candidate({ localDate: fixture.localDate });
    const claimId = await ctx.request(fixture.candidateId);
    const otherClaimId = await ctx.request(second.candidateId);
    assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId)));
    assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(otherClaimId)));
    const afterBoth = await ctx.activePoints(fixture.localDate);
    assert.equal(afterBoth.length, 1, "same surfer/photographer/beach/date earns at most one point");
    assert.ok(
      afterBoth[0].claim_id === claimId || afterBoth[0].claim_id === otherClaimId,
      "active ledger must reference one of the qualifying approved claims",
    );

    const ownerId = afterBoth[0].claim_id as string;
    const siblingId = ownerId === claimId ? otherClaimId : claimId;
    assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(ownerId, "revoke", "I discovered a mistaken attribution.", null)));
    assert.equal((await ctx.claim(ownerId)).status, "resolved");
    const afterFirstRevoke = await ctx.activePoints(fixture.localDate);
    assert.equal(afterFirstRevoke.length, 1, "sibling approved claim must keep the connection point");
    assert.equal(afterFirstRevoke[0].claim_id, siblingId, "ledger must retarget to the remaining approved claim");
    assert.equal(afterFirstRevoke[0].id, afterBoth[0].id, "retargeting must preserve the original ledger row");

    assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(siblingId, "revoke", "Both captures have the same attribution error.", null)));
    assert.deepEqual(await ctx.activePoints(fixture.localDate), []);
    for (const action of ["approve", "reject", "dispute", "resolve_approved", "resolve_rejected", "revoke"]) {
      for (const client of [ctx.surfer.client, ctx.photo.client, ctx.moderator.client]) {
        assertDenied(await client.rpc("transition_identity_claim", decision(claimId, action)), `revoked claim ${action}`);
      }
    }
    assert.equal(await ctx.request(fixture.candidateId), claimId);
    assert.deepEqual(await ctx.activePoints(fixture.localDate), []);
  });

  it("keeps a connection point when disputing one of two approved same-day claims", async () => {
    const fixture = await ctx.candidate();
    const second = await ctx.candidate({ localDate: fixture.localDate });
    const claimId = await ctx.request(fixture.candidateId);
    const otherClaimId = await ctx.request(second.candidateId);
    assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId)));
    assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(otherClaimId)));
    const afterBoth = await ctx.activePoints(fixture.localDate);
    assert.equal(afterBoth.length, 1);
    assert.ok(afterBoth[0].claim_id === claimId || afterBoth[0].claim_id === otherClaimId);

    const ownerId = afterBoth[0].claim_id as string;
    const siblingId = ownerId === claimId ? otherClaimId : claimId;
    assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", decision(ownerId, "dispute", "Please re-check this capture against the other authorized clip.", null)));
    assert.equal((await ctx.claim(ownerId)).status, "disputed");
    const afterFirstDispute = await ctx.activePoints(fixture.localDate);
    assert.equal(afterFirstDispute.length, 1, "sibling approved claim must keep the connection point after dispute");
    assert.equal(afterFirstDispute[0].claim_id, siblingId);
    assert.equal(afterFirstDispute[0].id, afterBoth[0].id);

    assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", decision(siblingId, "dispute", "Neither capture should remain attributed.", null)));
    assert.equal((await ctx.claim(siblingId)).status, "disputed");
    assert.deepEqual(await ctx.activePoints(fixture.localDate), [], "no approved claim may remain credited");
  });

  it("clears the connection point under concurrent sibling revoke and dispute/revoke", async () => {
    const trials = 12;
    for (let trial = 0; trial < trials; trial += 1) {
      const fixture = await ctx.candidate();
      const second = await ctx.candidate({ localDate: fixture.localDate });
      const claimId = await ctx.request(fixture.candidateId);
      const otherClaimId = await ctx.request(second.candidateId);
      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId)));
      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(otherClaimId)));
      assert.equal((await ctx.activePoints(fixture.localDate)).length, 1);

      const [first, secondResult] = await Promise.all([
        ctx.photo.client.rpc("transition_identity_claim", decision(claimId, "revoke", "Concurrent revoke A.", null)),
        ctx.photo.client.rpc("transition_identity_claim", decision(otherClaimId, "revoke", "Concurrent revoke B.", null)),
      ]);
      assertSuccess(first);
      assertSuccess(secondResult);
      assert.equal((await ctx.claim(claimId)).status, "resolved");
      assert.equal((await ctx.claim(otherClaimId)).status, "resolved");
      assert.deepEqual(
        await ctx.activePoints(fixture.localDate),
        [],
        `concurrent dual revoke must leave zero active points (trial ${trial + 1}/${trials})`,
      );
    }

    for (let trial = 0; trial < trials; trial += 1) {
      const fixture = await ctx.candidate();
      const second = await ctx.candidate({ localDate: fixture.localDate });
      const claimId = await ctx.request(fixture.candidateId);
      const otherClaimId = await ctx.request(second.candidateId);
      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId)));
      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(otherClaimId)));
      assert.equal((await ctx.activePoints(fixture.localDate)).length, 1);

      const [disputed, revoked] = await Promise.all([
        ctx.surfer.client.rpc("transition_identity_claim", decision(claimId, "dispute", "Concurrent dispute of the ledger-backed claim.", null)),
        ctx.photo.client.rpc("transition_identity_claim", decision(otherClaimId, "revoke", "Concurrent revoke of the sibling claim.", null)),
      ]);
      assertSuccess(disputed);
      assertSuccess(revoked);
      assert.equal((await ctx.claim(claimId)).status, "disputed");
      assert.equal((await ctx.claim(otherClaimId)).status, "resolved");
      assert.deepEqual(
        await ctx.activePoints(fixture.localDate),
        [],
        `concurrent dispute/revoke must leave zero active points (trial ${trial + 1}/${trials})`,
      );
    }
  });

  it("keeps one point under concurrent sibling re-approval after dual dispute", async () => {
    const trials = 12;
    for (let trial = 0; trial < trials; trial += 1) {
      const fixture = await ctx.candidate();
      const second = await ctx.candidate({ localDate: fixture.localDate });
      const claimId = await ctx.request(fixture.candidateId);
      const otherClaimId = await ctx.request(second.candidateId);
      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId)));
      assertSuccess(await ctx.photo.client.rpc("transition_identity_claim", decision(otherClaimId)));
      assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", decision(claimId, "dispute", "Open for concurrent re-approval.", null)));
      assertSuccess(await ctx.surfer.client.rpc("transition_identity_claim", decision(otherClaimId, "dispute", "Open sibling for concurrent re-approval.", null)));
      assert.deepEqual(await ctx.activePoints(fixture.localDate), []);

      const [first, secondResult] = await Promise.all([
        ctx.moderator.client.rpc("transition_identity_claim", decision(
          claimId, "resolve_approved", "Independent concurrent confirmation A.", "direct_confirmation",
        )),
        ctx.moderator.client.rpc("transition_identity_claim", decision(
          otherClaimId, "resolve_approved", "Independent concurrent confirmation B.", "direct_confirmation",
        )),
      ]);
      assertSuccess(first);
      assertSuccess(secondResult);
      assert.equal((await ctx.claim(claimId)).status, "approved");
      assert.equal((await ctx.claim(otherClaimId)).status, "approved");
      const points = await ctx.activePoints(fixture.localDate);
      assert.equal(points.length, 1, `concurrent re-approval must leave exactly one active point (trial ${trial + 1}/${trials})`);
      assert.ok(
        points[0].claim_id === claimId || points[0].claim_id === otherClaimId,
        `active ledger must reference a qualifying approved claim (trial ${trial + 1}/${trials})`,
      );
    }
  });

  it("rechecks live authorization at approval and keeps evidence/audit private", async () => {
    const fixture = await ctx.candidate();
    const claimId = await ctx.request(fixture.candidateId);
    assertSuccess(await ctx.photo.client.rpc("revoke_footage_candidate_share", { p_candidate_id: fixture.candidateId }));
    assertDenied(await ctx.photo.client.rpc("transition_identity_claim", decision(claimId)), "withdrawn authorization after request");
    const unavailable = await ctx.candidate();
    const unavailableId = await ctx.request(unavailable.candidateId);
    assertSuccess(await ctx.admin.from("media_assets").update({ moderation_status: "removed" }).eq("id", unavailable.mediaId));
    assertDenied(await ctx.photo.client.rpc("transition_identity_claim", decision(unavailableId)), "removed media after request");
    const consent = await ctx.candidate();
    const consentId = await ctx.request(consent.candidateId);
    assertSuccess(await ctx.surfer.client.from("footage_search_requests").update({ status: "cancelled" }).eq("id", consent.searchId));
    assertDenied(await ctx.photo.client.rpc("transition_identity_claim", decision(consentId)), "cancelled search after request");
    for (const client of [createAnonClient(), ctx.other.client]) {
      for (const table of ["identity_claims", "identity_claim_events", "beachhero_connection_ledger"]) {
        const rows = await client.from(table).select("*").eq(table === "identity_claims" ? "id" : "claim_id", claimId);
        assert.ok(rows.error || rows.data?.length === 0, `${table} must not leak another account's identity or evidence`);
      }
    }
    const history = await ctx.photo.client.from("identity_claim_events").select("*").eq("claim_id", claimId);
    assertSuccess(history);
    assert.equal(history.data?.length, 1);
    assert.equal(history.data![0].to_status, "requested", "failed decisions must not append misleading audit events");
  });
});
