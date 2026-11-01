/**
 * Local Storage upload lifecycle checks (HERO-9 follow-up).
 * Requires `npx supabase start` + `db reset` and apps/web env pointing at local.
 *
 *   npm run test:media-upload
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import {
  MEDIA_PRIVATE_BUCKET,
  buildPrivateMediaPath,
  storageObjectMatchesReservation,
} from "../src/lib/media/upload-rules.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const anon =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const service =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

describe("media upload Storage lifecycle", () => {
  it("rejects finalize-without-upload and accepts finalize after genuine bytes", async () => {
    const admin = createClient(url, service, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const email = `hero9-upload-${Date.now()}@example.test`;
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

    const client = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    assert.equal(signedIn.error, null, signedIn.error?.message);

    const mediaId = randomUUID();
    const bytes = Buffer.from("fake-jpeg-bytes-for-hero9");
    const mime = "image/jpeg";
    const storagePath = buildPrivateMediaPath({
      photographerId: userId,
      mediaId,
      mime,
    });

    const insert = await client.from("media_assets").insert({
      id: mediaId,
      photographer_id: userId,
      beach_id: beach!.id,
      media_type: "photo",
      storage_bucket: MEDIA_PRIVATE_BUCKET,
      storage_path: storagePath,
      visibility: "private",
      moderation_status: "pending",
      status: "uploading",
      capture_local_date: "2026-06-01",
      declared_byte_size: bytes.length,
      content_type: mime,
    });
    assert.equal(insert.error, null, insert.error?.message);

    // Negative: no Storage object yet → reservation must not match.
    const before = await client.storage.from(MEDIA_PRIVATE_BUCKET).info(storagePath);
    assert.ok(before.error || !before.data, "object must not exist before upload");
    assert.equal(
      storageObjectMatchesReservation(null, {
        declaredByteSize: bytes.length,
        declaredContentType: mime,
      }).ok,
      false,
    );

    // Owner cannot mark ready without verifying Storage in app logic; emulate gate.
    const premature = storageObjectMatchesReservation(
      before.data
        ? { size: before.data.size, contentType: before.data.contentType }
        : null,
      { declaredByteSize: bytes.length, declaredContentType: mime },
    );
    assert.equal(premature.ok, false);

    const uploaded = await client.storage
      .from(MEDIA_PRIVATE_BUCKET)
      .upload(storagePath, bytes, { contentType: mime, upsert: false });
    assert.equal(uploaded.error, null, uploaded.error?.message);

    const after = await client.storage.from(MEDIA_PRIVATE_BUCKET).info(storagePath);
    assert.equal(after.error, null, after.error?.message);
    const matched = storageObjectMatchesReservation(
      { size: after.data!.size, contentType: after.data!.contentType },
      { declaredByteSize: bytes.length, declaredContentType: mime },
    );
    assert.equal(matched.ok, true, JSON.stringify(matched));

    const finalize = await client
      .from("media_assets")
      .update({ status: "ready" })
      .eq("id", mediaId)
      .eq("photographer_id", userId)
      .eq("status", "uploading")
      .select("status")
      .single();
    assert.equal(finalize.error, null, finalize.error?.message);
    assert.equal(finalize.data?.status, "ready");

    // Other photographer cannot touch the private object.
    const otherEmail = `hero9-other-${Date.now()}@example.test`;
    const other = await admin.auth.admin.createUser({
      email: otherEmail,
      password,
      email_confirm: true,
    });
    assert.equal(other.error, null, other.error?.message);
    await admin
      .from("user_roles")
      .insert({ user_id: other.data.user!.id, role: "photographer" });

    const otherClient = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const otherSign = await otherClient.auth.signInWithPassword({
      email: otherEmail,
      password,
    });
    assert.equal(otherSign.error, null, otherSign.error?.message);

    const stolenInfo = await otherClient.storage
      .from(MEDIA_PRIVATE_BUCKET)
      .info(storagePath);
    assert.ok(stolenInfo.error || !stolenInfo.data);

    const stolenRemove = await otherClient.storage
      .from(MEDIA_PRIVATE_BUCKET)
      .remove([storagePath]);
    // remove may return empty data under RLS rather than hard error
    const stillThere = await client.storage.from(MEDIA_PRIVATE_BUCKET).info(storagePath);
    assert.equal(stillThere.error, null, stillThere.error?.message);
    assert.ok(stillThere.data);
    void stolenRemove;
  });
});
