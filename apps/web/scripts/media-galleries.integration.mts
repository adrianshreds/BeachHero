/**
 * Authenticated API + Storage revocation tests for HERO-15.
 *
 *   npm run test:media-galleries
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

describe("HERO-15 media galleries + footage inbox API", () => {
  it("hides internal fields, gates private inbox, and revokes public Storage URLs on takedown", async () => {
    const photo = await createSignedInTestUser({
      label: "hero15-photo",
      roles: ["photographer"],
      displayName: "Hero15 Photographer",
    });
    const surfer = await createSignedInTestUser({
      label: "hero15-surfer",
      roles: ["surfer"],
      displayName: "Hero15 Surfer",
    });
    const other = await createSignedInTestUser({
      label: "hero15-other",
      roles: ["surfer"],
      displayName: "Hero15 Other",
    });
    const admin = createServiceClient();
    const beach = await getBeachBySlug(admin, "rincon");

    const publicId = randomUUID();
    const privateId = randomUUID();
    const publicPath = `${photo.userId}/2026/${publicId}.jpg`;
    const privatePath = `${photo.userId}/2026/${privateId}.jpg`;
    const bytes = Buffer.from("hero15-gallery-bytes");

    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(publicPath, bytes, { contentType: "image/jpeg", upsert: false })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.storage
          .from("media-private")
          .upload(privatePath, bytes, { contentType: "image/jpeg", upsert: false })
      ).error,
      null,
    );

    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: publicId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-public",
          storage_path: publicPath,
          visibility: "public",
          moderation_status: "approved",
          status: "ready",
          capture_local_date: "2026-07-01",
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin.from("media_assets").insert({
          id: privateId,
          photographer_id: photo.userId,
          beach_id: beach.id,
          media_type: "photo",
          storage_bucket: "media-private",
          storage_path: privatePath,
          visibility: "private",
          moderation_status: "pending",
          status: "ready",
          capture_local_date: "2026-07-01",
          declared_byte_size: bytes.length,
          content_type: "image/jpeg",
        })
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
        local_surf_date: "2026-07-01",
        approx_start_at: "2026-07-01T15:00:00Z",
        approx_end_at: "2026-07-01T17:00:00Z",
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
        authorization_status: "pending_auth",
        match_basis: "manual_test",
      })
      .select("id")
      .single();
    assert.equal(candidate.error, null, candidate.error?.message);

    const guest = createAnonClient();

    // Anonymous public gallery works without internal fields.
    const gallery = await guest
      .from("media_public_gallery")
      .select("*")
      .eq("id", publicId);
    assert.equal(gallery.error, null, gallery.error?.message);
    assert.equal(gallery.data?.length, 1);
    const galleryRow = gallery.data![0] as Record<string, unknown>;
    for (const banned of [
      "photographer_id",
      "storage_path",
      "storage_bucket",
      "uploaded_at",
      "moderation_status",
      "visibility",
    ]) {
      assert.equal(
        banned in galleryRow,
        false,
        `anon gallery must not expose ${banned}`,
      );
    }

    // Authenticated ordinary user also cannot get internal columns via select.
    const authGallery = await surfer.client
      .from("media_public_gallery")
      .select("id, photographer_id, storage_path, storage_bucket")
      .eq("id", publicId);
    assert.ok(
      authGallery.error ||
        (authGallery.data?.[0] &&
          !("photographer_id" in (authGallery.data[0] as object)) &&
          !("storage_path" in (authGallery.data[0] as object))),
      "authenticated select of internal gallery fields must fail or omit columns",
    );

    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", privateId)
      ).data?.length ?? 0,
      0,
    );

    const guestInbox = await guest.from("footage_inbox").select("candidate_id");
    assert.ok(guestInbox.error || (guestInbox.data?.length ?? 0) === 0);

    const pendingInbox = await surfer.client
      .from("footage_inbox")
      .select("*")
      .eq("candidate_id", candidate.data!.id)
      .maybeSingle();
    assert.equal(pendingInbox.error, null, pendingInbox.error?.message);
    assert.equal(pendingInbox.data?.authorization_status, "pending_auth");
    assert.equal(pendingInbox.data?.preview_available, false);
    const inboxRow = pendingInbox.data as Record<string, unknown>;
    for (const banned of [
      "media_asset_id",
      "preview_storage_path",
      "preview_storage_bucket",
      "match_basis",
      "search_request_id",
      "surf_session_id",
      "photographer_id",
      "surfer_id",
    ]) {
      assert.equal(
        banned in inboxRow,
        false,
        `inbox must not expose ${banned}`,
      );
    }

    const pendingResolve = await surfer.client.rpc("resolve_footage_preview_media", {
      p_candidate_id: candidate.data!.id,
    });
    assert.equal(pendingResolve.error, null, pendingResolve.error?.message);
    assert.equal((pendingResolve.data ?? []).length, 0);

    const authorize = await photo.client
      .from("footage_candidates")
      .update({ authorization_status: "visible_to_surfer" })
      .eq("id", candidate.data!.id)
      .select("id")
      .single();
    assert.equal(authorize.error, null, authorize.error?.message);

    const visibleResolve = await surfer.client.rpc("resolve_footage_preview_media", {
      p_candidate_id: candidate.data!.id,
    });
    assert.equal(visibleResolve.error, null, visibleResolve.error?.message);
    assert.equal((visibleResolve.data ?? []).length, 1);

    const otherResolve = await other.client.rpc("resolve_footage_preview_media", {
      p_candidate_id: candidate.data!.id,
    });
    assert.equal((otherResolve.data ?? []).length, 0);

    const otherInbox = await other.client
      .from("footage_inbox")
      .select("candidate_id")
      .eq("candidate_id", candidate.data!.id);
    assert.equal(otherInbox.data?.length ?? 0, 0);

    // Withdrawal stops resolver immediately (proxy re-checks this every request).
    assert.equal(
      (
        await photo.client
          .from("footage_candidates")
          .update({ authorization_status: "withdrawn" })
          .eq("id", candidate.data!.id)
      ).error,
      null,
    );
    const withdrawnResolve = await surfer.client.rpc(
      "resolve_footage_preview_media",
      { p_candidate_id: candidate.data!.id },
    );
    assert.equal((withdrawnResolve.data ?? []).length, 0);

    // Mint a Storage signed URL *before* public takedown, then verify it fails after.
    const priorSigned = await admin.storage
      .from("media-public")
      .createSignedUrl(publicPath, 120);
    assert.equal(priorSigned.error, null, priorSigned.error?.message);
    assert.ok(priorSigned.data?.signedUrl);

    const beforeFetch = await fetch(priorSigned.data!.signedUrl);
    assert.equal(beforeFetch.status, 200, "pre-takedown signed URL must work");

    assert.equal(
      (
        await admin
          .from("media_assets")
          .update({ moderation_status: "removed" })
          .eq("id", publicId)
      ).error,
      null,
    );

    const afterRemoval = await guest
      .from("media_public_gallery")
      .select("id")
      .eq("id", publicId);
    assert.equal(afterRemoval.data?.length ?? 0, 0);

    const afterFetch = await fetch(priorSigned.data!.signedUrl);
    assert.ok(
      afterFetch.status === 400 ||
        afterFetch.status === 403 ||
        afterFetch.status === 404 ||
        afterFetch.status >= 500,
      `post-takedown signed URL must fail, got ${afterFetch.status}`,
    );

    const report = await surfer.client.rpc("submit_media_report", {
      p_media_id: privateId,
      p_reason: "inappropriate",
      p_details: "should fail after no visibility",
    });
    assert.ok(report.error, "cannot report inaccessible private media");
  });
});
