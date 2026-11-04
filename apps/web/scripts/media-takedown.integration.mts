/**
 * Authenticated API tests for HERO-19 media takedown + retention.
 *
 *   npm run test:media-takedown
 *
 * Requires local Supabase with HERO-19 migration applied (CI resets).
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

function assertNoStorageLeak(payload: unknown, label: string) {
  const text = JSON.stringify(payload);
  assert.ok(
    !/media-public|media-private|\.revoked-|storage_path|storage_bucket/i.test(
      text,
    ),
    `${label}: response must not leak Storage paths/buckets`,
  );
}

describe("HERO-19 media takedown + retention API", () => {
  it("blocks delivery immediately, enforces authz, reinstate window, and purge", async () => {
    const photo = await createSignedInTestUser({
      label: "hero19-td-photo",
      roles: ["photographer"],
      displayName: "TD Photographer",
    });
    const surfer = await createSignedInTestUser({
      label: "hero19-td-surfer",
      roles: ["surfer"],
      displayName: "TD Surfer",
    });
    const mod = await createSignedInTestUser({
      label: "hero19-td-mod",
      roles: ["moderator"],
      displayName: "TD Moderator",
    });
    const selfMod = await createSignedInTestUser({
      label: "hero19-td-selfmod",
      roles: ["moderator", "photographer"],
      displayName: "TD Self Mod",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    assert.equal(
      (
        await admin
          .from("profiles")
          .update({ matching_opt_in: true })
          .eq("id", surfer.userId)
      ).error,
      null,
    );

    const publicId = randomUUID();
    const privateId = randomUUID();
    const selfId = randomUUID();
    const publicPath = `${photo.userId}/2026/${publicId}.jpg`;
    const privatePath = `${photo.userId}/2026/${privateId}.jpg`;
    const selfPath = `${selfMod.userId}/2026/${selfId}.jpg`;
    const bytes = Buffer.from("hero19-takedown-bytes");

    for (const [bucket, path] of [
      ["media-public", publicPath],
      ["media-private", privatePath],
      ["media-private", selfPath],
    ] as const) {
      assert.equal(
        (
          await admin.storage
            .from(bucket)
            .upload(path, bytes, { contentType: "image/jpeg", upsert: false })
        ).error,
        null,
      );
    }

    assert.equal(
      (
        await admin.from("media_assets").insert([
          {
            id: publicId,
            photographer_id: photo.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-public",
            storage_path: publicPath,
            visibility: "public",
            moderation_status: "approved",
            status: "ready",
            capture_local_date: "2026-08-02",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
          {
            id: privateId,
            photographer_id: photo.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-private",
            storage_path: privatePath,
            visibility: "private",
            moderation_status: "pending",
            status: "ready",
            capture_local_date: "2026-08-02",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
          {
            id: selfId,
            photographer_id: selfMod.userId,
            beach_id: beach.id,
            media_type: "photo",
            storage_bucket: "media-private",
            storage_path: selfPath,
            visibility: "private",
            moderation_status: "pending",
            status: "ready",
            capture_local_date: "2026-08-02",
            declared_byte_size: bytes.length,
            content_type: "image/jpeg",
          },
        ])
      ).error,
      null,
    );

    const search = await admin
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach.id,
        source: "self_reported",
        purpose: "media_discovery",
        local_surf_date: "2026-08-02",
        approx_start_at: "2026-08-02T15:00:00Z",
        approx_end_at: "2026-08-02T17:00:00Z",
        consent_at: new Date().toISOString(),
        status: "submitted",
      })
      .select("id")
      .single();
    assert.equal(search.error, null, search.error?.message);

    const candidate = await admin
      .from("footage_candidates")
      .insert({
        surfer_id: surfer.userId,
        media_asset_id: privateId,
        search_request_id: search.data!.id,
        authorization_status: "visible_to_surfer",
        match_basis: "manual_test",
      })
      .select("id")
      .single();
    assert.equal(candidate.error, null, candidate.error?.message);
    const candidateId = candidate.data!.id;

    const guest = createAnonClient();

    // Pre-takedown: public gallery membership exists.
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      1,
    );

    // Non-moderator cannot take down.
    const nonMod = await surfer.client.rpc("take_down_media_asset", {
      p_media_id: publicId,
      p_reason: "nope",
    });
    assert.ok(nonMod.error, "non-moderator must not take down");
    assertNoStorageLeak(nonMod, "non-mod takedown error");

    // Self-review blocked.
    const selfTd = await selfMod.client.rpc("take_down_media_asset", {
      p_media_id: selfId,
      p_reason: "self",
    });
    assert.ok(selfTd.error, "self-moderator must not take down own upload");
    assert.match(
      selfTd.error!.message,
      /cannot take down their own media/i,
    );

    // Moderator takedown of public + private.
    const tdPublic = await mod.client.rpc("take_down_media_asset", {
      p_media_id: publicId,
      p_reason: "public abuse",
    });
    assert.equal(tdPublic.error, null, tdPublic.error?.message);
    assertNoStorageLeak(tdPublic.data, "takedown event");

    const tdPrivate = await mod.client.rpc("take_down_media_asset", {
      p_media_id: privateId,
      p_reason: "private privacy",
    });
    assert.equal(tdPrivate.error, null, tdPrivate.error?.message);

    // Immediate access loss: gallery, original Storage path, footage preview.
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      0,
    );

    assert.ok(
      (await admin.storage.from("media-public").download(publicPath)).error,
      "owner/original public path must fail after takedown",
    );
    assert.ok(
      (await admin.storage.from("media-private").download(privatePath)).error,
      "original private path must fail after takedown",
    );

    const inbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available")
      .eq("candidate_id", candidateId)
      .maybeSingle();
    assert.equal(inbox.data?.preview_available, false);

    // Photographer owner also cannot resolve public gallery membership.
    assert.equal(
      (
        await photo.client
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      0,
    );

    const event = await admin
      .from("media_takedown_events")
      .select(
        "id, reason, moderator_id, purged_at, previous_storage_path, revoked_storage_path",
      )
      .eq("media_asset_id", publicId)
      .is("reinstated_at", null)
      .maybeSingle();
    assert.equal(event.error, null, event.error?.message);
    assert.equal(event.data?.reason, "public abuse");
    assert.equal(event.data?.moderator_id, mod.userId);
    assert.equal(event.data?.purged_at, null);
    assertNoStorageLeak(
      { reason: event.data?.reason, moderator_id: event.data?.moderator_id },
      "audit summary",
    );

    // Reinstate within window.
    const reinstate = await mod.client.rpc("reinstate_media_asset", {
      p_media_id: publicId,
      p_notes: "false positive",
    });
    assert.equal(reinstate.error, null, reinstate.error?.message);
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      1,
    );

    // Take down again, expire window, purge, reinstate denied.
    assert.equal(
      (
        await mod.client.rpc("take_down_media_asset", {
          p_media_id: publicId,
          p_reason: "purge path",
        })
      ).error,
      null,
    );

    assert.equal(
      (
        await admin
          .from("media_takedown_events")
          .update({
            taken_down_at: new Date(Date.now() - 40 * 86400000).toISOString(),
            reinstate_deadline_at: new Date(
              Date.now() - 10 * 86400000,
            ).toISOString(),
          })
          .eq("media_asset_id", publicId)
          .is("reinstated_at", null)
          .is("purged_at", null)
      ).error,
      null,
    );

    const purged = await admin.rpc("purge_expired_revoked_media_storage", {
      p_limit: 50,
    });
    assert.equal(purged.error, null, purged.error?.message);
    assert.ok(
      Array.isArray(purged.data) && purged.data.length >= 1,
      "purge must process expired rows",
    );

    // Idempotent re-run.
    const purgedAgain = await admin.rpc("purge_expired_revoked_media_storage", {
      p_limit: 50,
    });
    assert.equal(purgedAgain.error, null, purgedAgain.error?.message);

    const afterPurge = await admin
      .from("media_takedown_events")
      .select(
        "purged_at, previous_storage_path, revoked_storage_path, reason, moderator_id",
      )
      .eq("media_asset_id", publicId)
      .not("purged_at", "is", null)
      .order("taken_down_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    assert.ok(afterPurge.data?.purged_at);
    assert.equal(afterPurge.data?.previous_storage_path, null);
    assert.equal(afterPurge.data?.revoked_storage_path, null);
    assert.equal(afterPurge.data?.reason, "purge path");
    assert.ok(afterPurge.data?.moderator_id);

    // Active non-revoked object still present.
    assert.equal(
      (await admin.storage.from("media-private").download(selfPath)).error,
      null,
      "purge must not delete active content",
    );

    const lateReinstate = await mod.client.rpc("reinstate_media_asset", {
      p_media_id: publicId,
      p_notes: "too late",
    });
    assert.ok(lateReinstate.error, "reinstate after purge must fail");

    // Clients cannot list/purge.
    assert.ok(
      (await mod.client.rpc("list_revoked_media_due_for_purge", { p_limit: 5 }))
        .error,
      "moderator JWT must not list purge candidates",
    );
    assert.ok(
      (
        await mod.client.rpc("purge_expired_revoked_media_storage", {
          p_limit: 5,
        })
      ).error,
      "moderator JWT must not purge storage",
    );
  });
});
