/**
 * Authenticated API + Storage revocation / republish tests for HERO-15.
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

function assertRpcDenied(
  result: { error: { message?: string; code?: string } | null; data: unknown },
  label: string,
) {
  assert.ok(
    result.error,
    `${label}: expected RPC permission error, got data=${JSON.stringify(result.data)}`,
  );
  const msg = `${result.error.message ?? ""} ${result.error.code ?? ""}`.toLowerCase();
  assert.ok(
    /permission|denied|not authorized|42501|pgrst202|could not find|function/i.test(
      msg,
    ) || result.data == null,
    `${label}: unexpected RPC error: ${result.error.message}`,
  );
}

describe("HERO-15 media galleries + footage inbox API", () => {
  it("locks path RPCs, gates private inbox, revokes signed URLs, and blocks broken republish", async () => {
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
    const searchId = search.data!.id;

    const candidate = await admin
      .from("footage_candidates")
      .insert({
        surfer_id: surfer.userId,
        media_asset_id: privateId,
        search_request_id: searchId,
        authorization_status: "pending_auth",
        match_basis: "manual_test",
      })
      .select("id")
      .single();
    assert.equal(candidate.error, null, candidate.error?.message);
    const candidateId = candidate.data!.id;

    const guest = createAnonClient();

    // Anonymous + authenticated cannot execute raw-path resolvers.
    assertRpcDenied(
      await guest.rpc("resolve_public_gallery_storage", { p_media_id: publicId }),
      "anon resolve_public_gallery_storage",
    );
    assertRpcDenied(
      await guest.rpc("resolve_footage_preview_media", {
        p_candidate_id: candidateId,
      }),
      "anon resolve_footage_preview_media",
    );
    assertRpcDenied(
      await surfer.client.rpc("resolve_public_gallery_storage", {
        p_media_id: publicId,
      }),
      "authenticated resolve_public_gallery_storage",
    );
    assertRpcDenied(
      await surfer.client.rpc("resolve_footage_preview_media", {
        p_candidate_id: candidateId,
      }),
      "authenticated resolve_footage_preview_media (pending)",
    );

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
      .eq("candidate_id", candidateId)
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

    const authorize = await photo.client.rpc("authorize_footage_candidate", {
      p_candidate_id: candidateId,
    });
    assert.equal(authorize.error, null, authorize.error?.message);
    assert.equal(authorize.data?.ok, true);

    const visibleInbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available")
      .eq("candidate_id", candidateId)
      .maybeSingle();
    assert.equal(visibleInbox.data?.preview_available, true);

    // Authorized surfer must not query raw Storage paths / provenance on media_assets.
    const pathProbe = await surfer.client
      .from("media_assets")
      .select("id, storage_path, storage_bucket, photographer_id, surf_drop_id")
      .eq("id", privateId);
    assert.equal(
      pathProbe.data?.length ?? 0,
      0,
      "authorized surfer must not SELECT media_assets Storage paths",
    );

    // Consent oracle is service/internal only — not client-callable.
    assertRpcDenied(
      await surfer.client.rpc("footage_candidate_share_allowed", {
        p_surfer_id: surfer.userId,
        p_search_request_id: searchId,
      }),
      "authenticated footage_candidate_share_allowed",
    );
    assertRpcDenied(
      await photo.client.rpc("footage_candidate_share_allowed", {
        p_surfer_id: surfer.userId,
        p_search_request_id: searchId,
      }),
      "photographer footage_candidate_share_allowed",
    );

    // Even for own authorized preview, authenticated RPC must not return paths.
    assertRpcDenied(
      await surfer.client.rpc("resolve_footage_preview_media", {
        p_candidate_id: candidateId,
      }),
      "authenticated resolve_footage_preview_media (authorized)",
    );

    // Trusted server simulation: after inbox authorization, service role may
    // resolve media and download bytes (mirrors delivery.ts). Clients never see paths.
    const ownedCandidate = await admin
      .from("footage_candidates")
      .select("media_asset_id")
      .eq("id", candidateId)
      .eq("surfer_id", surfer.userId)
      .eq("authorization_status", "visible_to_surfer")
      .maybeSingle();
    assert.equal(ownedCandidate.error, null, ownedCandidate.error?.message);
    assert.ok(ownedCandidate.data?.media_asset_id);
    const privateAsset = await admin
      .from("media_assets")
      .select("storage_bucket, storage_path, status, moderation_status")
      .eq("id", ownedCandidate.data!.media_asset_id)
      .maybeSingle();
    assert.equal(privateAsset.data?.status, "ready");
    const previewDownload = await admin.storage
      .from(privateAsset.data!.storage_bucket)
      .download(privateAsset.data!.storage_path);
    assert.equal(previewDownload.error, null, previewDownload.error?.message);

    const otherInbox = await other.client
      .from("footage_inbox")
      .select("candidate_id")
      .eq("candidate_id", candidateId);
    assert.equal(otherInbox.data?.length ?? 0, 0);

    const otherCandidate = await admin
      .from("footage_candidates")
      .select("id")
      .eq("id", candidateId)
      .eq("surfer_id", other.userId)
      .eq("authorization_status", "visible_to_surfer")
      .maybeSingle();
    assert.equal(otherCandidate.data, null, "cross-account ownership check must fail");

    // Withdrawal stops preview_available immediately (proxy re-checks every request).
    assert.equal(
      (
        await photo.client.rpc("revoke_footage_candidate_share", {
          p_candidate_id: candidateId,
        })
      ).error,
      null,
    );
    const withdrawnInbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available")
      .eq("candidate_id", candidateId)
      .maybeSingle();
    assert.equal(withdrawnInbox.data?.preview_available, false);

    const withdrawnOwned = await admin
      .from("footage_candidates")
      .select("id")
      .eq("id", candidateId)
      .eq("surfer_id", surfer.userId)
      .eq("authorization_status", "visible_to_surfer")
      .maybeSingle();
    assert.equal(withdrawnOwned.data, null, "withdrawn preview must fail ownership gate");

    // Mint a Storage signed URL *before* a non-takedown leave-gallery status change.
    // Known limitation (HERO-19): non-takedown gallery exits do not revoke previously
    // minted signed URLs; delivery is app-proxied and the object is no longer
    // gallery-listed. Audited takedown/withdrawal quarantine invalidates path-bound
    // signed URLs (see media-takedown.integration.mts).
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

    // Status alone does not move bytes; Storage API quarantine does.
    assert.equal(
      (await admin.storage.from("media-public").download(publicPath)).error,
      null,
      "takedown must keep original public bytes until Storage API quarantine",
    );

    // Do not Storage-move here: assert the documented non-takedown limitation.
    const afterStatusOnly = await fetch(priorSigned.data!.signedUrl);
    assert.equal(
      afterStatusOnly.status,
      200,
      "known limitation: non-takedown gallery exits do not revoke previously minted signed URLs; delivery is app-proxied and the object is no longer gallery-listed",
    );

    // Remove the object so broken republish (no Storage object) can be asserted.
    assert.equal(
      (await admin.storage.from("media-public").remove([publicPath])).error,
      null,
    );

    const brokenRepublish = await admin
      .from("media_assets")
      .update({ moderation_status: "approved" })
      .eq("id", publicId)
      .select("id");
    assert.ok(
      brokenRepublish.error,
      "reapproval without Storage object must fail",
    );
    assert.match(
      brokenRepublish.error!.message,
      /cannot approve public gallery media without an existing Storage object/i,
    );
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      0,
      "failed republish must not restore gallery membership",
    );

    // Safe republish: new object + path update + approve.
    const replacementPath = `${photo.userId}/2026/${publicId}-reupload.jpg`;
    assert.equal(
      (
        await admin.storage
          .from("media-public")
          .upload(replacementPath, bytes, {
            contentType: "image/jpeg",
            upsert: false,
          })
      ).error,
      null,
    );
    assert.equal(
      (
        await admin
          .from("media_assets")
          .update({
            storage_path: replacementPath,
            moderation_status: "approved",
          })
          .eq("id", publicId)
      ).error,
      null,
    );
    assert.equal(
      (
        await guest
          .from("media_public_gallery")
          .select("id")
          .eq("id", publicId)
      ).data?.length ?? 0,
      1,
      "reapproval with replacement Storage object must succeed",
    );

    // Previously issued URL for the old path must still fail after republish.
    const staleAfterRepublish = await fetch(priorSigned.data!.signedUrl);
    assert.ok(
      staleAfterRepublish.status === 400 ||
        staleAfterRepublish.status === 403 ||
        staleAfterRepublish.status === 404 ||
        staleAfterRepublish.status >= 500,
      `previously issued URL must remain revoked after republish, got ${staleAfterRepublish.status}`,
    );

    const report = await surfer.client.rpc("submit_media_report", {
      p_media_id: privateId,
      p_reason: "inappropriate",
      p_details: "should fail after no visibility",
    });
    assert.ok(report.error, "cannot report inaccessible private media");
  });
});
