/**
 * Local Storage upload lifecycle + DB finalize enforcement (HERO-9).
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
  it("blocks ready bypasses and finalizes only after verified Storage bytes", async () => {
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

    // Negative: cannot insert a ready row directly.
    const readyInsert = await client.from("media_assets").insert({
      id: randomUUID(),
      photographer_id: userId,
      beach_id: beach!.id,
      media_type: "photo",
      storage_bucket: MEDIA_PRIVATE_BUCKET,
      storage_path: `${userId}/2026/ready-bypass-${randomUUID()}.jpg`,
      visibility: "private",
      moderation_status: "pending",
      status: "ready",
      capture_local_date: "2026-06-01",
      declared_byte_size: bytes.length,
      content_type: mime,
    });
    assert.ok(readyInsert.error, "insert status=ready must fail for clients");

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

    // Negative: cannot escalate uploading → ready without Storage / RPC.
    const directReady = await client
      .from("media_assets")
      .update({ status: "ready" })
      .eq("id", mediaId)
      .select("status");
    assert.ok(directReady.error, "direct status=ready update must fail");
    const stillUploading = await client
      .from("media_assets")
      .select("status")
      .eq("id", mediaId)
      .single();
    assert.equal(stillUploading.data?.status, "uploading");

    // Negative: prepared metadata is immutable.
    const mutateMeta = await client
      .from("media_assets")
      .update({
        declared_byte_size: bytes.length + 99,
        content_type: "image/png",
        storage_path: `${userId}/2026/mutated-${randomUUID()}.jpg`,
      })
      .eq("id", mediaId);
    assert.ok(mutateMeta.error, "prepared metadata mutation must fail");

    // Negative: finalize RPC without Storage object.
    const prematureRpc = await client.rpc("finalize_media_upload", {
      p_media_id: mediaId,
    });
    assert.ok(prematureRpc.error, "finalize without Storage must fail");

    const uploaded = await client.storage
      .from(MEDIA_PRIVATE_BUCKET)
      .upload(storagePath, bytes, { contentType: mime, upsert: false });
    assert.equal(uploaded.error, null, uploaded.error?.message);

    // Positive: authorized finalize after genuine bytes.
    const finalize = await client.rpc("finalize_media_upload", {
      p_media_id: mediaId,
    });
    assert.equal(finalize.error, null, finalize.error?.message);
    const after = await client
      .from("media_assets")
      .select("status")
      .eq("id", mediaId)
      .single();
    assert.equal(after.data?.status, "ready");

    // Negative: cannot overwrite a finalized Storage object.
    const overwrite = await client.storage
      .from(MEDIA_PRIVATE_BUCKET)
      .upload(storagePath, Buffer.from("overwrite-attempt"), {
        contentType: mime,
        upsert: true,
      });
    assert.ok(overwrite.error, "overwrite of finalized object must fail");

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
    const stillThere = await client.storage.from(MEDIA_PRIVATE_BUCKET).info(storagePath);
    assert.equal(stillThere.error, null, stillThere.error?.message);
    assert.ok(stillThere.data);
    void stolenRemove;
  });
});
