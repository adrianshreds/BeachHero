/**
 * Authenticated API tests for HERO-16 privacy-safe historical matching.
 *
 *   npm run test:footage-matching
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  createAnonClient,
  createSignedInTestUser,
  createServiceClient,
  getBeachBySlug,
} from "./lib/supabase-test.ts";

function assertRpcDenied(
  result: { error: { message?: string; code?: string } | null; data: unknown },
  label: string,
) {
  assert.ok(
    result.error,
    `${label}: expected RPC denial, got data=${JSON.stringify(result.data)}`,
  );
}

describe("HERO-16 privacy-safe historical footage matching", () => {
  it("matches consented overlaps as pending_auth and denies leakage / scoring side effects", async () => {
    const photo = await createSignedInTestUser({
      label: "hero16-photo",
      roles: ["photographer"],
      displayName: "Hero16 Photographer",
    });
    const surfer = await createSignedInTestUser({
      label: "hero16-surfer",
      roles: ["surfer"],
      displayName: "Hero16 Surfer",
    });
    const other = await createSignedInTestUser({
      label: "hero16-other",
      roles: ["surfer"],
      displayName: "Hero16 Other",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");
    const otherBeach = await getBeachBySlug(admin, "trestles");

    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", surfer.userId)
      ).error,
      null,
    );
    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", other.userId)
      ).error,
      null,
    );

    const dropId = randomUUID();
    const adjacentDropId = randomUUID();
    const wrongBeachDropId = randomUUID();
    const mediaId = randomUUID();
    const adjacentMediaId = randomUUID();
    const wrongBeachMediaId = randomUUID();
    // Unique window avoids collisions with other suite fixtures on shared local DB.
    const start = "2028-04-20T10:00:00.000Z";
    const end = "2028-04-20T12:00:00.000Z";
    const adjStart = "2028-04-20T12:00:00.000Z";
    const adjEnd = "2028-04-20T13:00:00.000Z";
    const localDate = "2028-04-20";
    const bytes = Buffer.from("hero16-match-bytes");

    assert.equal(
      (
        await admin.from("surf_drops").insert({
          id: dropId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          title: "Hero16 Overlap",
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
        await admin.from("surf_drops").insert({
          id: adjacentDropId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          title: "Hero16 Adjacent",
          capture_start_at: adjStart,
          capture_end_at: adjEnd,
          capture_local_date: localDate,
          status: "ready",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("surf_drops").insert({
          id: wrongBeachDropId,
          photographer_id: photo.userId,
          beach_id: otherBeach.id,
          title: "Hero16 Wrong Beach",
          capture_start_at: start,
          capture_end_at: end,
          capture_local_date: localDate,
          status: "ready",
        })
      ).error,
      null,
    );

    for (const [id, path, drop, beachId] of [
      [mediaId, `${photo.userId}/2026/${mediaId}.jpg`, dropId, beach.id],
      [
        adjacentMediaId,
        `${photo.userId}/2026/${adjacentMediaId}.jpg`,
        adjacentDropId,
        beach.id,
      ],
      [
        wrongBeachMediaId,
        `${photo.userId}/2026/${wrongBeachMediaId}.jpg`,
        wrongBeachDropId,
        otherBeach.id,
      ],
    ] as const) {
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
            id,
            photographer_id: photo.userId,
            beach_id: beachId,
            surf_drop_id: drop,
            media_type: "photo",
            storage_bucket: "media-private",
            storage_path: path,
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
    }

    const search = await admin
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
      })
      .select("id")
      .single();
    assert.equal(search.error, null, search.error?.message);
    const searchId = search.data!.id;

    const guest = createAnonClient();
    assertRpcDenied(
      await guest.rpc("match_footage_search_request", {
        p_search_request_id: searchId,
        p_limit: 25,
      }),
      "anon match_footage_search_request",
    );
    assertRpcDenied(
      await surfer.client.rpc("match_footage_search_request", {
        p_search_request_id: searchId,
        p_limit: 25,
      }),
      "authenticated match_footage_search_request",
    );

    const standingsBefore = await admin
      .from("surfhero_monthly_standings")
      .select("surfer_id", { count: "exact", head: true });
    const claimsBefore = await admin
      .from("identity_claims")
      .select("id", { count: "exact", head: true });
    const ledgerBefore = await admin
      .from("beachhero_connection_ledger")
      .select("id", { count: "exact", head: true });

    const matched = await admin.rpc("match_footage_search_request", {
      p_search_request_id: searchId,
      p_limit: 25,
    });
    assert.equal(matched.error, null, matched.error?.message);
    assert.equal(matched.data?.ok, true, JSON.stringify(matched.data));
    assert.equal(matched.data?.inserted, 1, JSON.stringify(matched.data));

    const candidates = await admin
      .from("footage_candidates")
      .select("id, authorization_status, match_basis, media_asset_id, surfer_id")
      .eq("search_request_id", searchId);
    assert.equal(candidates.error, null, candidates.error?.message);
    assert.equal(candidates.data?.length, 1);
    assert.equal(candidates.data![0].authorization_status, "pending_auth");
    assert.equal(candidates.data![0].match_basis, "beach_time_overlap");
    assert.equal(candidates.data![0].media_asset_id, mediaId);
    assert.equal(candidates.data![0].surfer_id, surfer.userId);

    const rerun = await admin.rpc("match_footage_search_request", {
      p_search_request_id: searchId,
      p_limit: 25,
    });
    assert.equal(rerun.data?.inserted, 0, "rerun must be idempotent");
    assert.equal(
      (
        await admin
          .from("footage_candidates")
          .select("id")
          .eq("search_request_id", searchId)
      ).data?.length,
      1,
    );

    // Pending auth: inbox shows no preview; content gate stays closed.
    const inbox = await surfer.client
      .from("footage_inbox")
      .select("candidate_id, preview_available, authorization_status")
      .eq("candidate_id", candidates.data![0].id)
      .maybeSingle();
    assert.equal(inbox.error, null, inbox.error?.message);
    assert.equal(inbox.data?.authorization_status, "pending_auth");
    assert.equal(inbox.data?.preview_available, false);

    const otherInbox = await other.client
      .from("footage_inbox")
      .select("candidate_id")
      .eq("candidate_id", candidates.data![0].id);
    assert.equal(otherInbox.data?.length ?? 0, 0);

    const photoDiscovery = await photo.client
      .from("footage_search_requests")
      .select("id, approx_start_at, approx_end_at")
      .eq("id", searchId);
    assert.equal(
      photoDiscovery.data?.length ?? 0,
      0,
      "photographer must not read discovery times",
    );

    const guestCandidates = await guest.from("footage_candidates").select("id");
    assert.ok(
      guestCandidates.error || (guestCandidates.data?.length ?? 0) === 0,
      "anon must not enumerate candidates",
    );

    // Photographer cannot read raw candidate identities / search linkage.
    const photoRaw = await photo.client
      .from("footage_candidates")
      .select("id, surfer_id, search_request_id, match_basis")
      .eq("id", candidates.data![0].id);
    assert.equal(
      photoRaw.data?.length ?? 0,
      0,
      "photographer must not SELECT raw footage_candidates rows",
    );

    const shareQueue = await photo.client
      .from("footage_share_queue")
      .select("*")
      .eq("candidate_id", candidates.data![0].id)
      .maybeSingle();
    assert.equal(shareQueue.error, null, shareQueue.error?.message);
    assert.equal(shareQueue.data?.media_asset_id, mediaId);
    assert.equal(shareQueue.data?.authorization_status, "pending_auth");
    for (const banned of ["surfer_id", "search_request_id", "match_basis", "created_at"]) {
      assert.equal(
        banned in (shareQueue.data as Record<string, unknown>),
        false,
        `share queue must not expose ${banned}`,
      );
    }

    // Opaque authorize RPC unlocks scoped preview for the surfer only.
    const authorized = await photo.client.rpc("authorize_footage_candidate", {
      p_candidate_id: candidates.data![0].id,
    });
    assert.equal(authorized.error, null, authorized.error?.message);
    assert.equal(authorized.data?.ok, true);

    const visibleInbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available")
      .eq("candidate_id", candidates.data![0].id)
      .maybeSingle();
    assert.equal(visibleInbox.data?.preview_available, true);

    // Negative: authorized surfer cannot read Storage paths via media_assets REST.
    const mediaPathLeak = await surfer.client
      .from("media_assets")
      .select("id, storage_path, storage_bucket")
      .eq("id", mediaId);
    assert.equal(
      mediaPathLeak.data?.length ?? 0,
      0,
      "authorized surfer must not query media_assets Storage paths",
    );

    // Negative: consent oracle is not directly executable by authenticated clients.
    assertRpcDenied(
      await surfer.client.rpc("footage_candidate_share_allowed", {
        p_surfer_id: surfer.userId,
        p_search_request_id: searchId,
      }),
      "authenticated footage_candidate_share_allowed",
    );

    // Positive: service role still runs the oracle for trusted delivery checks.
    const shareOk = await admin.rpc("footage_candidate_share_allowed", {
      p_surfer_id: surfer.userId,
      p_search_request_id: searchId,
    });
    assert.equal(shareOk.error, null, shareOk.error?.message);
    assert.equal(shareOk.data, true);

    // Positive: photographer still reads own media_assets (upload / studio paths).
    const photoOwn = await photo.client
      .from("media_assets")
      .select("id, storage_path, storage_bucket")
      .eq("id", mediaId)
      .maybeSingle();
    assert.equal(photoOwn.error, null, photoOwn.error?.message);
    assert.ok(photoOwn.data?.storage_path, "photographer must retain Storage path access");

    // Positive: trusted delivery can resolve + download bytes after authorization.
    const deliveryCandidate = await admin
      .from("footage_candidates")
      .select("media_asset_id")
      .eq("id", candidates.data![0].id)
      .eq("surfer_id", surfer.userId)
      .eq("authorization_status", "visible_to_surfer")
      .maybeSingle();
    assert.ok(deliveryCandidate.data?.media_asset_id);
    const deliveryAsset = await admin
      .from("media_assets")
      .select("storage_bucket, storage_path")
      .eq("id", deliveryCandidate.data!.media_asset_id)
      .maybeSingle();
    const deliveryBytes = await admin.storage
      .from(deliveryAsset.data!.storage_bucket)
      .download(deliveryAsset.data!.storage_path);
    assert.equal(deliveryBytes.error, null, deliveryBytes.error?.message);
    assert.ok(
      deliveryBytes.data && (await deliveryBytes.data.arrayBuffer()).byteLength > 0,
      "authorized proxy delivery must stream media bytes",
    );

    // Opt-out withdraws immediately (including authorized previews).
    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: false })
          .eq("id", surfer.userId)
      ).error,
      null,
    );
    const withdrawn = await admin
      .from("footage_candidates")
      .select("authorization_status")
      .eq("id", candidates.data![0].id)
      .maybeSingle();
    assert.equal(withdrawn.data?.authorization_status, "withdrawn");

    const afterOptOutInbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available")
      .eq("candidate_id", candidates.data![0].id)
      .maybeSingle();
    assert.equal(afterOptOutInbox.data?.preview_available, false);

    // Photographer cannot reauthorize after opt-out / withdrawal.
    const reauth = await photo.client.rpc("authorize_footage_candidate", {
      p_candidate_id: candidates.data![0].id,
    });
    assert.ok(reauth.error, "reauthorization after opt-out must fail");

    // Restore opt-in and prove a rematch stays pending (withdrawn not revived).
    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", surfer.userId)
      ).error,
      null,
    );
    const rematch = await admin.rpc("match_footage_search_request", {
      p_search_request_id: searchId,
      p_limit: 25,
    });
    assert.equal(rematch.error, null, rematch.error?.message);
    assert.equal(rematch.data?.inserted, 0);
    assert.equal(
      (
        await admin
          .from("footage_candidates")
          .select("authorization_status")
          .eq("id", candidates.data![0].id)
          .maybeSingle()
      ).data?.authorization_status,
      "withdrawn",
    );

    // Adjacent / wrong-beach never created candidates beyond the overlap media.
    assert.equal(
      (
        await admin
          .from("footage_candidates")
          .select("id")
          .eq("surfer_id", surfer.userId)
          .in("media_asset_id", [adjacentMediaId, wrongBeachMediaId])
      ).data?.length ?? 0,
      0,
    );

    const standingsAfter = await admin
      .from("surfhero_monthly_standings")
      .select("surfer_id", { count: "exact", head: true });
    const claimsAfter = await admin
      .from("identity_claims")
      .select("id", { count: "exact", head: true });
    const ledgerAfter = await admin
      .from("beachhero_connection_ledger")
      .select("id", { count: "exact", head: true });
    assert.equal(standingsAfter.count, standingsBefore.count);
    assert.equal(claimsAfter.count, claimsBefore.count);
    assert.equal(ledgerAfter.count, ledgerBefore.count);
  });
});
