import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  MEDIA_PRIVATE_BUCKET,
  buildPrivateMediaPath,
} from "../src/lib/media/upload-rules.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)) {
  throw new Error("HERO-40 live verify only runs against a local disposable stack");
}
const base = process.env.HERO40_HTTP_BASE_URL ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) {
  throw new Error("HERO40_HTTP_BASE_URL must be a local app server");
}
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "";
const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
assert.ok(anonKey && service, "local demo anon + service keys are required");

const noPersist = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, service, noPersist);
const anon = createClient(url, anonKey, noPersist);

const CAPTURE_DATE = "2026-06-02";

async function signedInAccount(email: string) {
  const password = `Synthetic-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.equal(created.error, null, created.error?.message);
  const client = createClient(url, anonKey, noPersist);
  const login = await client.auth.signInWithPassword({ email, password });
  assert.equal(login.error, null, login.error?.message);
  return { client, userId: login.data.user!.id };
}

async function uploadFinalizedPhoto(
  client: SupabaseClient,
  userId: string,
  beachId: string,
  label: string,
) {
  const bytes = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, ...Buffer.from(`hero40-synthetic-${label}-${randomUUID()}`), 0xff, 0xd9,
  ]);
  const mediaId = randomUUID();
  const storagePath = buildPrivateMediaPath({ photographerId: userId, mediaId, mime: "image/jpeg" });
  const reserve = await client.from("media_assets").insert({
    id: mediaId,
    photographer_id: userId,
    beach_id: beachId,
    media_type: "photo",
    storage_bucket: MEDIA_PRIVATE_BUCKET,
    storage_path: storagePath,
    visibility: "private",
    moderation_status: "pending",
    status: "uploading",
    capture_local_date: CAPTURE_DATE,
    declared_byte_size: bytes.length,
    content_type: "image/jpeg",
  });
  assert.equal(reserve.error, null, reserve.error?.message);
  const upload = await client.storage
    .from(MEDIA_PRIVATE_BUCKET)
    .upload(storagePath, bytes, { contentType: "image/jpeg", upsert: false });
  assert.equal(upload.error, null, upload.error?.message);
  const finalize = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
  assert.equal(finalize.error, null, finalize.error?.message);
  return { mediaId, storagePath, bytes };
}

async function anonListed(ids: string[]) {
  const { data, error } = await anon.from("media_public_gallery").select("id").in("id", ids);
  assert.equal(error, null, error?.message);
  return new Set((data ?? []).map((r) => r.id as string));
}

async function httpContent(mediaId: string) {
  const res = await fetch(`${base}/api/media/${mediaId}/content`, { redirect: "manual" });
  const body = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    body,
    contentType: res.headers.get("content-type"),
    cacheControl: res.headers.get("cache-control"),
    headerDump: JSON.stringify([...res.headers.entries()]),
  };
}


it("reporting another owner's published photo preserves anonymous listing and identical response bytes", async () => {
  const owner = await signedInAccount("owner@example.test");
  const reporter = await signedInAccount("reporter@example.test");
  const beach = await admin.from("beaches").select("id").eq("slug", "rincon").single();
  assert.equal(beach.error, null);
  const photo = await uploadFinalizedPhoto(owner.client, owner.userId, beach.data!.id, "report");
  const publication = await owner.client.rpc("publish_owned_media", { p_media_id: photo.mediaId });
  assert.equal(publication.error, null, publication.error?.message);
  async function assertPublic() {
    assert.ok((await anonListed([photo.mediaId])).has(photo.mediaId));
    const response = await httpContent(photo.mediaId);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, photo.bytes);
  }
  await assertPublic();
  const report = await reporter.client.rpc("submit_media_report", {
    p_media_id: photo.mediaId, p_reason: "Synthetic QA concern", p_details: null,
  });
  assert.equal(report.error, null, report.error?.message);
  assert.ok(report.data);
  await assertPublic();
});
