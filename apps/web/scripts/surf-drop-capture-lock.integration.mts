/**
 * Authenticated API negative tests for Surf Drop capture lock (HERO-10).
 * Requires local Supabase (`npx supabase start` + `db reset`).
 *
 *   npm run test:surf-drop-lock
 */
import assert from "node:assert/strict";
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

describe("Surf Drop capture lock via authenticated API", () => {
  it("blocks capture updates, detach/reassign, capture rewrite, and hard-delete bypasses", async () => {
    const admin = createClient(url, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const email = `hero10-lock-${Date.now()}@example.test`;
    const password = "SurfCode1";

    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    assert.equal(created.error, null, created.error?.message);
    const userId = created.data.user!.id;
    await admin.from("user_roles").insert({ user_id: userId, role: "photographer" });

    const { data: beach } = await admin
      .from("beaches")
      .select("id")
      .eq("slug", "rincon")
      .single();
    assert.ok(beach?.id);

    const { data: drop, error: dropError } = await admin
      .from("surf_drops")
      .insert({
        photographer_id: userId,
        beach_id: beach!.id,
        title: "API lock drop",
        capture_start_at: "2026-08-01T14:00:00Z",
        capture_end_at: "2026-08-01T17:00:00Z",
        capture_local_date: "2026-08-01",
        default_visibility: "private",
        status: "ready",
      })
      .select("id")
      .single();
    assert.equal(dropError, null, dropError?.message);

    const { data: otherDrop, error: otherDropError } = await admin
      .from("surf_drops")
      .insert({
        photographer_id: userId,
        beach_id: beach!.id,
        title: "Other drop",
        capture_start_at: "2026-08-03T14:00:00Z",
        capture_end_at: "2026-08-03T17:00:00Z",
        capture_local_date: "2026-08-03",
        default_visibility: "private",
        status: "ready",
      })
      .select("id")
      .single();
    assert.equal(otherDropError, null, otherDropError?.message);

    const { data: media, error: mediaError } = await admin
      .from("media_assets")
      .insert({
        photographer_id: userId,
        beach_id: beach!.id,
        surf_drop_id: drop!.id,
        media_type: "photo",
        storage_bucket: "media-private",
        storage_path: `${userId}/2026/api-lock-${Date.now()}.jpg`,
        visibility: "public",
        moderation_status: "pending",
        status: "ready",
        capture_local_date: "2026-08-01",
        capture_taken_at: "2026-08-01T15:30:00Z",
        declared_byte_size: 128,
        content_type: "image/jpeg",
      })
      .select("id")
      .single();
    assert.equal(mediaError, null, mediaError?.message);

    // Incomplete uploading reservation must still be deletable for retry cleanup.
    const { data: uploading, error: uploadingError } = await admin
      .from("media_assets")
      .insert({
        photographer_id: userId,
        beach_id: beach!.id,
        media_type: "photo",
        storage_bucket: "media-private",
        storage_path: `${userId}/2026/uploading-${Date.now()}.jpg`,
        visibility: "private",
        moderation_status: "pending",
        status: "uploading",
        capture_local_date: "2026-08-01",
        declared_byte_size: 64,
        content_type: "image/jpeg",
      })
      .select("id")
      .single();
    assert.equal(uploadingError, null, uploadingError?.message);

    const client = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    assert.equal(signedIn.error, null, signedIn.error?.message);

    const titleOk = await client
      .from("surf_drops")
      .update({ title: "API lock drop retitled" })
      .eq("id", drop!.id)
      .select("title")
      .single();
    assert.equal(titleOk.error, null, titleOk.error?.message);
    assert.equal(titleOk.data?.title, "API lock drop retitled");

    const captureBlocked = await client
      .from("surf_drops")
      .update({ capture_local_date: "2026-08-02" })
      .eq("id", drop!.id)
      .select("capture_local_date");
    assert.ok(
      captureBlocked.error,
      "authenticated capture_local_date update must fail when media is public",
    );

    const windowBlocked = await client
      .from("surf_drops")
      .update({
        capture_start_at: "2026-08-01T10:00:00Z",
        capture_end_at: "2026-08-01T22:00:00Z",
      })
      .eq("id", drop!.id);
    assert.ok(
      windowBlocked.error,
      "authenticated capture window update must fail when media is public",
    );

    // (a) Detach / reassign ready public-pending media must fail.
    const detach = await client
      .from("media_assets")
      .update({ surf_drop_id: null })
      .eq("id", media!.id);
    assert.ok(detach.error, "detach ready public media must fail");

    const reassign = await client
      .from("media_assets")
      .update({ surf_drop_id: otherDrop!.id })
      .eq("id", media!.id);
    assert.ok(reassign.error, "reassign ready public media must fail");

    // (b) Capture timestamp rewrite on ready/public media must fail.
    const captureRewrite = await client
      .from("media_assets")
      .update({
        capture_taken_at: "2026-08-01T11:00:00Z",
        capture_local_date: "2026-08-02",
      })
      .eq("id", media!.id);
    assert.ok(
      captureRewrite.error,
      "capture rewrite on ready public media must fail",
    );

    // (c) Hard-delete ready/reviewed media must fail; drop stays locked.
    // RLS often returns zero rows with no error instead of raising.
    const hardDelete = await client
      .from("media_assets")
      .delete()
      .eq("id", media!.id)
      .select("id");
    assert.equal(
      (hardDelete.data ?? []).length,
      0,
      "hard-delete ready public media must affect zero rows",
    );
    const mediaStillLinked = await client
      .from("media_assets")
      .select("id, surf_drop_id")
      .eq("id", media!.id)
      .maybeSingle();
    assert.equal(mediaStillLinked.error, null, mediaStillLinked.error?.message);
    assert.equal(mediaStillLinked.data?.id, media!.id);
    assert.equal(mediaStillLinked.data?.surf_drop_id, drop!.id);

    const stillLocked = await client
      .from("surf_drops")
      .update({ capture_local_date: "2026-08-04" })
      .eq("id", drop!.id)
      .select("id");
    assert.ok(
      stillLocked.error || (stillLocked.data ?? []).length === 0,
      "Surf Drop must stay locked after failed delete bypass",
    );

    const cleanupUploading = await client
      .from("media_assets")
      .delete()
      .eq("id", uploading!.id)
      .select("id");
    assert.equal(
      cleanupUploading.error,
      null,
      cleanupUploading.error?.message ?? "uploading cleanup must succeed",
    );

    // Legitimate new uploading reservation still works.
    const freshUpload = await client.from("media_assets").insert({
      photographer_id: userId,
      beach_id: beach!.id,
      media_type: "photo",
      storage_bucket: "media-private",
      storage_path: `${userId}/2026/fresh-${Date.now()}.jpg`,
      visibility: "private",
      moderation_status: "pending",
      status: "uploading",
      capture_local_date: "2026-08-01",
      declared_byte_size: 32,
      content_type: "image/jpeg",
    });
    assert.equal(freshUpload.error, null, freshUpload.error?.message);

    const { data: lockedFlag, error: flagError } = await client.rpc(
      "surf_drop_capture_is_locked",
      { p_drop_id: drop!.id },
    );
    assert.equal(flagError, null, flagError?.message);
    assert.equal(lockedFlag, true);

    // Public → private must not unlock the Surf Drop capture window.
    const backToPrivate = await client
      .from("media_assets")
      .update({ visibility: "private" })
      .eq("id", media!.id)
      .select("visibility")
      .single();
    assert.equal(backToPrivate.error, null, backToPrivate.error?.message);
    assert.equal(backToPrivate.data?.visibility, "private");

    const afterPrivateFlag = await client.rpc("surf_drop_capture_is_locked", {
      p_drop_id: drop!.id,
    });
    assert.equal(afterPrivateFlag.error, null, afterPrivateFlag.error?.message);
    assert.equal(
      afterPrivateFlag.data,
      true,
      "drop must stay locked after public→private toggle",
    );

    const captureAfterPrivate = await client
      .from("surf_drops")
      .update({
        capture_start_at: "2026-08-01T09:00:00Z",
        capture_end_at: "2026-08-01T21:00:00Z",
        capture_local_date: "2026-08-01",
      })
      .eq("id", drop!.id)
      .select("id");
    assert.ok(
      captureAfterPrivate.error || (captureAfterPrivate.data ?? []).length === 0,
      "capture window update must fail after public→private bypass attempt",
    );

    const titleStillOk = await client
      .from("surf_drops")
      .update({ title: "Still editable title" })
      .eq("id", drop!.id)
      .select("title")
      .single();
    assert.equal(titleStillOk.error, null, titleStillOk.error?.message);
    assert.equal(titleStillOk.data?.title, "Still editable title");
  });

  it("keeps capture locked after ready media returns from public review to private", async () => {
    const admin = createClient(url, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const email = `hero10-sticky-${Date.now()}@example.test`;
    const password = "SurfCode1";

    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    assert.equal(created.error, null, created.error?.message);
    const userId = created.data.user!.id;
    await admin.from("user_roles").insert({ user_id: userId, role: "photographer" });

    const { data: beach } = await admin
      .from("beaches")
      .select("id")
      .eq("slug", "rincon")
      .single();
    assert.ok(beach?.id);

    const { data: drop, error: dropError } = await admin
      .from("surf_drops")
      .insert({
        photographer_id: userId,
        beach_id: beach!.id,
        title: "Sticky lock drop",
        capture_start_at: "2026-09-01T14:00:00Z",
        capture_end_at: "2026-09-01T17:00:00Z",
        capture_local_date: "2026-09-01",
        default_visibility: "private",
        status: "ready",
      })
      .select("id, capture_locked_at")
      .single();
    assert.equal(dropError, null, dropError?.message);
    assert.equal(drop!.capture_locked_at, null);

    const { data: media, error: mediaError } = await admin
      .from("media_assets")
      .insert({
        photographer_id: userId,
        beach_id: beach!.id,
        surf_drop_id: drop!.id,
        media_type: "photo",
        storage_bucket: "media-private",
        storage_path: `${userId}/2026/sticky-${Date.now()}.jpg`,
        visibility: "private",
        moderation_status: "pending",
        status: "ready",
        capture_local_date: "2026-09-01",
        capture_taken_at: "2026-09-01T15:00:00Z",
        declared_byte_size: 64,
        content_type: "image/jpeg",
      })
      .select("id")
      .single();
    assert.equal(mediaError, null, mediaError?.message);

    const client = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    assert.equal(signedIn.error, null, signedIn.error?.message);

    // Private ready media: capture window remains editable.
    const earlyEdit = await client
      .from("surf_drops")
      .update({
        capture_start_at: "2026-09-01T13:00:00Z",
        capture_end_at: "2026-09-01T18:00:00Z",
      })
      .eq("id", drop!.id)
      .select("capture_start_at")
      .single();
    assert.equal(earlyEdit.error, null, earlyEdit.error?.message);

    // 1) Ready media enters public review.
    const enterPublic = await client
      .from("media_assets")
      .update({ visibility: "public" })
      .eq("id", media!.id)
      .select("visibility")
      .single();
    assert.equal(enterPublic.error, null, enterPublic.error?.message);
    assert.equal(enterPublic.data?.visibility, "public");

    const lockedAt = await client
      .from("surf_drops")
      .select("capture_locked_at")
      .eq("id", drop!.id)
      .single();
    assert.equal(lockedAt.error, null, lockedAt.error?.message);
    assert.ok(lockedAt.data?.capture_locked_at, "public review must stamp capture_locked_at");

    // 2) Photographer returns media to private.
    const backPrivate = await client
      .from("media_assets")
      .update({ visibility: "private" })
      .eq("id", media!.id)
      .select("visibility")
      .single();
    assert.equal(backPrivate.error, null, backPrivate.error?.message);
    assert.equal(backPrivate.data?.visibility, "private");

    const stillSticky = await client.rpc("surf_drop_capture_is_locked", {
      p_drop_id: drop!.id,
    });
    assert.equal(stillSticky.error, null, stillSticky.error?.message);
    assert.equal(stillSticky.data, true);

    // 3–4) Capture window mutation must be rejected by the database.
    const mutateWindow = await client
      .from("surf_drops")
      .update({
        capture_start_at: "2026-09-02T09:00:00Z",
        capture_end_at: "2026-09-02T21:00:00Z",
        capture_local_date: "2026-09-02",
      })
      .eq("id", drop!.id)
      .select("id");
    assert.ok(
      mutateWindow.error || (mutateWindow.data ?? []).length === 0,
      "database must reject capture window change after public→private",
    );

    const titleOk = await client
      .from("surf_drops")
      .update({ title: "Title after sticky lock" })
      .eq("id", drop!.id)
      .select("title")
      .single();
    assert.equal(titleOk.error, null, titleOk.error?.message);
    assert.equal(titleOk.data?.title, "Title after sticky lock");
  });
});
