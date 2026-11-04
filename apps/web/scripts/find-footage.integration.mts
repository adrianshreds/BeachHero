/**
 * HERO-24 invite resolve + consented search + trusted matcher wiring.
 *
 *   npm run test:find-footage
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  createAnonClient,
  createSignedInTestUser,
  createServiceClient,
  getBeachBySlug,
} from "./lib/supabase-test.ts";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

describe("HERO-24 photographer referral + find-footage matching", () => {
  it("resolves scoped invites, runs owned matching, and denies cross-user match", async () => {
    const photo = await createSignedInTestUser({
      label: "hero24-photo",
      roles: ["photographer"],
      displayName: "Hero24 Photographer",
    });
    const surfer = await createSignedInTestUser({
      label: "hero24-surfer",
      roles: ["surfer"],
      displayName: "Hero24 Surfer",
    });
    const other = await createSignedInTestUser({
      label: "hero24-other",
      roles: ["surfer"],
      displayName: "Hero24 Other",
    });
    const admin = createServiceClient();
    const guest = createAnonClient();
    const beach = await getBeachBySlug(admin, "rincon");

    const dropId = randomUUID();
    const mediaId = randomUUID();
    const start = "2028-08-12T16:00:00.000Z";
    const end = "2028-08-12T18:00:00.000Z";
    const localDate = "2028-08-12";
    const bytes = Buffer.from("hero24-match-bytes");
    const storagePath = `${photo.userId}/2028/${mediaId}.jpg`;

    assert.equal(
      (
        await admin.from("surf_drops").insert({
          id: dropId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          title: "Hero24 Drop",
          capture_start_at: start,
          capture_end_at: end,
          capture_local_date: localDate,
          status: "ready",
        })
      ).error,
      null,
    );

    assert.equal(
      (
        await admin.storage
          .from("media-private")
          .upload(storagePath, bytes, { contentType: "image/jpeg", upsert: false })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: mediaId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          surf_drop_id: dropId,
          media_type: "photo",
          storage_bucket: "media-private",
          storage_path: storagePath,
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
          capture_local_date: localDate,
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );

    const rawToken = `hero24tok_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const tokenHash = sha256Hex(rawToken);
    const tokenId = randomUUID();
    assert.equal(
      (
        await admin.from("referral_tokens").insert({
          id: tokenId,
          token_hash: tokenHash,
          photographer_id: photo.userId,
          beach_id: beach.id,
          surf_drop_id: dropId,
          prefill_local_date: localDate,
          status: "active",
          expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        })
      ).error,
      null,
    );

    // Anon cannot resolve or match.
    assert.ok(
      (await guest.rpc("resolve_referral_token", { p_token_hash: tokenHash }))
        .error,
      "anon must not resolve referral tokens",
    );
    assert.ok(
      (
        await guest.rpc("match_footage_search_request", {
          p_search_request_id: randomUUID(),
          p_limit: 5,
        })
      ).error,
      "anon must not execute matcher",
    );

    // Service role resolves allowlisted prefill (server invite landing path).
    const resolved = await admin.rpc("resolve_referral_token", {
      p_token_hash: tokenHash,
    });
    assert.equal(resolved.error, null, resolved.error?.message);
    const row = Array.isArray(resolved.data)
      ? resolved.data[0]
      : resolved.data;
    assert.equal(row.referral_token_id, tokenId);
    assert.equal(row.beach_id, beach.id);
    assert.equal(row.beach_slug, "rincon");
    assert.equal(row.surf_drop_id, dropId);
    assert.ok(!("token_hash" in (row as object)));

    // Wrong hash → empty.
    const wrong = await admin.rpc("resolve_referral_token", {
      p_token_hash: sha256Hex("not-the-token"),
    });
    assert.equal(wrong.error, null, wrong.error?.message);
    assert.equal(
      Array.isArray(wrong.data) ? wrong.data.length : wrong.data ? 1 : 0,
      0,
    );

    // Surfer creates consented discovery (mirrors onboarding action insert).
    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", surfer.userId)
      ).error,
      null,
    );
    const search = await surfer.client
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: localDate,
        approx_start_at: start,
        approx_end_at: end,
        consent_at: new Date().toISOString(),
        status: "submitted",
        referral_token_id: tokenId,
      })
      .select("id")
      .single();
    assert.equal(search.error, null, search.error?.message);
    const searchId = search.data!.id;

    // Authenticated cannot call matcher RPC directly.
    assert.ok(
      (
        await surfer.client.rpc("match_footage_search_request", {
          p_search_request_id: searchId,
          p_limit: 25,
        })
      ).error,
      "authenticated must not execute matcher",
    );

    // Cross-user: other surfer must not read the request.
    const leak = await other.client
      .from("footage_search_requests")
      .select("id")
      .eq("id", searchId);
    assert.equal(leak.data?.length ?? 0, 0);

    // Trusted server match (service role) after ownership would be checked in app.
    const matched = await admin.rpc("match_footage_search_request", {
      p_search_request_id: searchId,
      p_limit: 25,
    });
    assert.equal(matched.error, null, matched.error?.message);
    assert.equal(matched.data?.ok, true);
    assert.ok((matched.data?.inserted ?? 0) >= 1);

    const inbox = await surfer.client
      .from("footage_inbox")
      .select("candidate_id, authorization_status, preview_available")
      .eq("authorization_status", "pending_auth");
    assert.equal(inbox.error, null, inbox.error?.message);
    assert.ok((inbox.data?.length ?? 0) >= 1);
    assert.equal(inbox.data![0].preview_available, false);

    // Consent race: opt-out first, then matcher must fail closed and not re-enable.
    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: false })
          .eq("id", surfer.userId)
      ).error,
      null,
    );
    const raced = await admin.rpc("match_footage_search_request", {
      p_search_request_id: searchId,
      p_limit: 25,
    });
    assert.equal(raced.error, null, raced.error?.message);
    assert.equal(raced.data?.ok, false);
    assert.equal(raced.data?.reason, "matching_opt_out");
    const optInAfterRace = await admin
      .from("profiles")
      .select("matching_opt_in")
      .eq("id", surfer.userId)
      .maybeSingle();
    assert.equal(optInAfterRace.data?.matching_opt_in, false);

    // Cancel withdraws candidates after opt-out.
    assert.equal(
      (
        await surfer.client
          .from("footage_search_requests")
          .update({ status: "cancelled" })
          .eq("id", searchId)
      ).error,
      null,
    );
    const afterCancel = await admin
      .from("footage_candidates")
      .select("authorization_status")
      .eq("search_request_id", searchId);
    assert.ok(
      (afterCancel.data ?? []).every((row) => row.authorization_status === "withdrawn"),
    );

    // Tampered / wrong hash must not resolve; revoked token fails after landing.
    const tampered = await admin.rpc("resolve_referral_token", {
      p_token_hash: sha256Hex("tampered-cookie-value"),
    });
    assert.equal(
      Array.isArray(tampered.data) ? tampered.data.length : tampered.data ? 1 : 0,
      0,
    );

    assert.equal(
      (
        await admin
          .from("referral_tokens")
          .update({ status: "revoked", revoked_at: new Date().toISOString() })
          .eq("id", tokenId)
      ).error,
      null,
    );
    const revoked = await admin.rpc("resolve_referral_token", {
      p_token_hash: tokenHash,
    });
    assert.equal(
      Array.isArray(revoked.data) ? revoked.data.length : revoked.data ? 1 : 0,
      0,
    );

    // Mismatched beach must not inherit this referral id (app checks beachId).
    const otherBeach = await getBeachBySlug(admin, "trestles");
    assert.notEqual(otherBeach.id, beach.id);

    // Discovery never writes SurfHero standings.
    const standings = await admin
      .from("surfhero_monthly_standings")
      .select("surfer_id", { count: "exact", head: true })
      .eq("surfer_id", surfer.userId);
    assert.equal(standings.count ?? 0, 0);
  });

  it("cancels only the selected search; keeps opt-in and sibling searches", async () => {
    const photo = await createSignedInTestUser({
      label: "hero24-cancel-photo",
      roles: ["photographer"],
      displayName: "Cancel Photo",
    });
    const surfer = await createSignedInTestUser({
      label: "hero24-cancel-surfer",
      roles: ["surfer"],
      displayName: "Cancel Surfer",
    });
    const stranger = await createSignedInTestUser({
      label: "hero24-cancel-stranger",
      roles: ["surfer"],
      displayName: "Cancel Stranger",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");
    const otherBeach = await getBeachBySlug(admin, "trestles");
    const dropId = randomUUID();
    const mediaId = randomUUID();
    const startA = "2028-10-03T16:00:00.000Z";
    const endA = "2028-10-03T18:00:00.000Z";
    const dateA = "2028-10-03";
    const startB = "2028-10-04T16:00:00.000Z";
    const endB = "2028-10-04T18:00:00.000Z";
    const dateB = "2028-10-04";
    const path = `${photo.userId}/2028/${mediaId}.jpg`;
    const bytes = Buffer.from("hero24-cancel-bytes");

    assert.equal(
      (
        await admin.from("surf_drops").insert({
          id: dropId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          title: "Cancel Drop",
          capture_start_at: startA,
          capture_end_at: endA,
          capture_local_date: dateA,
          status: "ready",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.storage
          .from("media-private")
          .upload(path, bytes, { contentType: "image/jpeg", upsert: false })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: mediaId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          surf_drop_id: dropId,
          media_type: "photo",
          storage_bucket: "media-private",
          storage_path: path,
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
          capture_local_date: dateA,
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );

    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", surfer.userId)
      ).error,
      null,
    );

    const searchA = await surfer.client
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: dateA,
        approx_start_at: startA,
        approx_end_at: endA,
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(searchA.error, null, searchA.error?.message);

    const searchB = await surfer.client
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: otherBeach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: dateB,
        approx_start_at: startB,
        approx_end_at: endB,
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(searchB.error, null, searchB.error?.message);

    // Unauthorized request id: stranger cannot cancel surfer's search.
    const unauthorized = await stranger.client
      .from("footage_search_requests")
      .update({ status: "cancelled" })
      .eq("id", searchA.data!.id)
      .select("id")
      .maybeSingle();
    assert.equal(unauthorized.data, null);

    // Cancel A only — mirrors cancelFindFootageAction (no profile-wide opt-out).
    const cancelA = await surfer.client
      .from("footage_search_requests")
      .update({ status: "cancelled" })
      .eq("id", searchA.data!.id)
      .eq("surfer_id", surfer.userId)
      .neq("status", "cancelled")
      .select("id")
      .maybeSingle();
    assert.equal(cancelA.error, null, cancelA.error?.message);
    assert.equal(cancelA.data?.id, searchA.data!.id);

    const profile = await admin
      .from("profiles")
      .select("matching_opt_in")
      .eq("id", surfer.userId)
      .maybeSingle();
    assert.equal(profile.data?.matching_opt_in, true);

    const sibling = await admin
      .from("footage_search_requests")
      .select("id, status")
      .eq("id", searchB.data!.id)
      .maybeSingle();
    assert.equal(sibling.data?.status, "submitted");

    const afterCancelA = await admin.rpc("match_footage_search_request", {
      p_search_request_id: searchA.data!.id,
      p_limit: 25,
    });
    assert.equal(afterCancelA.error, null, afterCancelA.error?.message);
    assert.equal(afterCancelA.data?.ok, false);
    // Cancel immediately tombstones detail (HERO-19 B1); no rematch/resurrection.
    assert.ok(
      afterCancelA.data?.reason === "request_tombstoned" ||
        afterCancelA.data?.reason === "request_not_matchable",
      `unexpected match reason after cancel: ${afterCancelA.data?.reason}`,
    );

    // Sibling remains matchable while account opt-in stays true.
    const matchB = await admin.rpc("match_footage_search_request", {
      p_search_request_id: searchB.data!.id,
      p_limit: 25,
    });
    assert.equal(matchB.error, null, matchB.error?.message);
    assert.equal(matchB.data?.ok, true);

    // Unknown request id must not mutate profile consent.
    const beforeUnknown = await admin
      .from("profiles")
      .select("matching_opt_in")
      .eq("id", surfer.userId)
      .maybeSingle();
    assert.equal(beforeUnknown.data?.matching_opt_in, true);
    const unknown = await surfer.client
      .from("footage_search_requests")
      .update({ status: "cancelled" })
      .eq("id", randomUUID())
      .eq("surfer_id", surfer.userId)
      .select("id")
      .maybeSingle();
    assert.equal(unknown.data, null);
    const afterUnknown = await admin
      .from("profiles")
      .select("matching_opt_in")
      .eq("id", surfer.userId)
      .maybeSingle();
    assert.equal(afterUnknown.data?.matching_opt_in, true);
  });

  it("failed search insert leaves matching_opt_in unchanged", async () => {
    const surfer = await createSignedInTestUser({
      label: "hero24-fail-create",
      roles: ["surfer"],
      displayName: "Fail Create Surfer",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: false })
          .eq("id", surfer.userId)
      ).error,
      null,
    );

    // Invalid range (end before start) should fail create; consent stays off.
    const failed = await surfer.client.from("footage_search_requests").insert({
      surfer_id: surfer.userId,
      beach_id: beach.id,
      source: "self_reported",
      purpose: "media_discovery",
      local_surf_date: "2028-11-01",
      approx_start_at: "2028-11-01T18:00:00.000Z",
      approx_end_at: "2028-11-01T16:00:00.000Z",
      consent_at: new Date().toISOString(),
      status: "submitted",
    });
    assert.ok(failed.error, "invalid time range must fail insert");

    const profile = await admin
      .from("profiles")
      .select("matching_opt_in")
      .eq("id", surfer.userId)
      .maybeSingle();
    assert.equal(profile.data?.matching_opt_in, false);
  });
});
