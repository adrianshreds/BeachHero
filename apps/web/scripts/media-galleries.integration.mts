/**
 * Authenticated API tests for HERO-15 public gallery + private inbox.
 *
 *   npm run test:media-galleries
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const anon =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const service =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

async function createUser(
  label: string,
  roles: Array<"surfer" | "photographer" | "moderator">,
) {
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = `hero15-${label}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.test`;
  const password = "SurfCode1";
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.equal(created.error, null, created.error?.message);
  const userId = created.data.user!.id;
  for (const role of roles) {
    await admin.from("user_roles").insert({ user_id: userId, role });
  }
  await admin
    .from("profiles")
    .update({ display_name: `Hero15 ${label}` })
    .eq("id", userId);

  const client = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  return { admin, client, userId };
}

describe("HERO-15 media galleries + footage inbox API", () => {
  it("exposes approved public gallery to anon and gates private inbox", async () => {
    const photo = await createUser("photo", ["photographer"]);
    const surfer = await createUser("surfer", ["surfer"]);
    const other = await createUser("other", ["surfer"]);
    const admin = photo.admin;

    const { data: beach, error: beachError } = await admin
      .from("beaches")
      .select("id, slug")
      .eq("slug", "rincon")
      .single();
    assert.equal(beachError, null, beachError?.message);

    const publicId = randomUUID();
    const privateId = randomUUID();
    const publicPath = `${photo.userId}/2026/${publicId}.jpg`;
    const privatePath = `${photo.userId}/2026/${privateId}.jpg`;
    const bytes = Buffer.from("hero15-gallery-bytes");

    const publicUpload = await admin.storage
      .from("media-public")
      .upload(publicPath, bytes, { contentType: "image/jpeg", upsert: false });
    assert.equal(publicUpload.error, null, publicUpload.error?.message);

    const privateUpload = await admin.storage
      .from("media-private")
      .upload(privatePath, bytes, { contentType: "image/jpeg", upsert: false });
    assert.equal(privateUpload.error, null, privateUpload.error?.message);

    const publicInsert = await admin.from("media_assets").insert({
      id: publicId,
      photographer_id: photo.userId,
      beach_id: beach!.id,
      media_type: "photo",
      storage_bucket: "media-public",
      storage_path: publicPath,
      visibility: "public",
      moderation_status: "approved",
      status: "ready",
      capture_local_date: "2026-07-01",
      declared_byte_size: bytes.length,
      content_type: "image/jpeg",
    });
    assert.equal(publicInsert.error, null, publicInsert.error?.message);

    const privateInsert = await admin.from("media_assets").insert({
      id: privateId,
      photographer_id: photo.userId,
      beach_id: beach!.id,
      media_type: "photo",
      storage_bucket: "media-private",
      storage_path: privatePath,
      visibility: "private",
      moderation_status: "pending",
      status: "ready",
      capture_local_date: "2026-07-01",
      declared_byte_size: bytes.length,
      content_type: "image/jpeg",
    });
    assert.equal(privateInsert.error, null, privateInsert.error?.message);

    const search = await admin
      .from("footage_search_requests")
      .insert({
        surfer_id: surfer.userId,
        beach_id: beach!.id,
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

    const guest = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const gallery = await guest
      .from("media_public_gallery")
      .select("id, beach_slug, photographer_display_name")
      .eq("id", publicId);
    assert.equal(gallery.error, null, gallery.error?.message);
    assert.equal(gallery.data?.length, 1);
    assert.equal(gallery.data![0]!.beach_slug, "rincon");

    const privateInGallery = await guest
      .from("media_public_gallery")
      .select("id")
      .eq("id", privateId);
    assert.equal(privateInGallery.data?.length ?? 0, 0);

    const guestInbox = await guest.from("footage_inbox").select("candidate_id");
    assert.ok(guestInbox.error || (guestInbox.data?.length ?? 0) === 0);

    const pendingInbox = await surfer.client
      .from("footage_inbox")
      .select("candidate_id, authorization_status, preview_available, preview_storage_path")
      .eq("candidate_id", candidate.data!.id)
      .maybeSingle();
    assert.equal(pendingInbox.error, null, pendingInbox.error?.message);
    assert.equal(pendingInbox.data?.authorization_status, "pending_auth");
    assert.equal(pendingInbox.data?.preview_available, false);
    assert.equal(pendingInbox.data?.preview_storage_path, null);

    const authorize = await photo.client
      .from("footage_candidates")
      .update({ authorization_status: "visible_to_surfer" })
      .eq("id", candidate.data!.id)
      .select("id")
      .single();
    assert.equal(authorize.error, null, authorize.error?.message);

    const visibleInbox = await surfer.client
      .from("footage_inbox")
      .select("preview_available, preview_storage_path")
      .eq("candidate_id", candidate.data!.id)
      .maybeSingle();
    assert.equal(visibleInbox.error, null, visibleInbox.error?.message);
    assert.equal(visibleInbox.data?.preview_available, true);
    assert.equal(visibleInbox.data?.preview_storage_path, privatePath);

    const otherInbox = await other.client
      .from("footage_inbox")
      .select("candidate_id")
      .eq("candidate_id", candidate.data!.id);
    assert.equal(otherInbox.data?.length ?? 0, 0);

    const otherMedia = await other.client
      .from("media_assets")
      .select("id")
      .eq("id", privateId);
    assert.equal(otherMedia.data?.length ?? 0, 0);

    const report = await surfer.client.rpc("submit_media_report", {
      p_media_id: publicId,
      p_reason: "inappropriate",
      p_details: "hero15 api test",
    });
    assert.equal(report.error, null, report.error?.message);

    const signedPublic = await admin.storage
      .from("media-public")
      .createSignedUrl(publicPath, 60);
    assert.equal(signedPublic.error, null, signedPublic.error?.message);
    assert.ok(signedPublic.data?.signedUrl);

    await admin
      .from("media_assets")
      .update({ moderation_status: "removed" })
      .eq("id", publicId);

    const afterRemoval = await guest
      .from("media_public_gallery")
      .select("id")
      .eq("id", publicId);
    assert.equal(afterRemoval.data?.length ?? 0, 0);
  });
});
