/**
 * HERO-40 live verification against a disposable local Supabase stack
 * (`supabase start` + `db reset`) and a locally built `next start` server.
 * Synthetic @example.test accounts and synthetic bytes only. Never point this
 * at a hosted project. Verification only: not for merge.
 *
 *   HERO40_HTTP_BASE_URL=http://127.0.0.1:3000 \
 *     node --experimental-strip-types --test scripts/hero40-live-verify.integration.mts
 *
 * Proves on real Postgres/RLS/Storage + the app byte proxy:
 *  - an owner explicitly publishes a finalized private photo (no moderator
 *    approval fabricated, row stays media-private / pending);
 *  - anonymous visitors then list it and fetch its bytes through
 *    /api/media/{id}/content without a raw Storage path or signed URL;
 *  - an unpublished finalized photo and a historical pending-public request
 *    (visibility='public', moderation pending, never owner-published) stay
 *    private everywhere;
 *  - anon / another account cannot publish someone else's media;
 *  - publish retry on the same saved media ID is idempotent; withdraw hides it.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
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
const observations: Record<string, unknown> = {};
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

async function row(mediaId: string) {
  const { data, error } = await admin
    .from("media_assets")
    .select("status, visibility, moderation_status, storage_bucket")
    .eq("id", mediaId)
    .single();
  assert.equal(error, null, error?.message);
  return data!;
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

async function httpText(path: string) {
  const res = await fetch(`${base}${path}`, { redirect: "manual" });
  return { status: res.status, text: await res.text() };
}

describe("HERO-40 live: explicit owner publication + anonymous retrieval", () => {
  const stamp = Date.now();
  let owner: Awaited<ReturnType<typeof signedInAccount>>;
  let other: Awaited<ReturnType<typeof signedInAccount>>;
  let beachId: string;
  let pub: Awaited<ReturnType<typeof uploadFinalizedPhoto>>;
  let unpublished: Awaited<ReturnType<typeof uploadFinalizedPhoto>>;
  let historical: Awaited<ReturnType<typeof uploadFinalizedPhoto>>;
  const secrets = () => [
    pub.storagePath, unpublished.storagePath, historical.storagePath, owner.userId, "media-private",
  ];

  it("setup: synthetic owner + other account, three finalized private photos", async () => {
    owner = await signedInAccount(`hero40-owner-${stamp}@example.test`);
    other = await signedInAccount(`hero40-other-${stamp}@example.test`);
    const beach = await admin.from("beaches").select("id, is_public").eq("slug", "rincon").single();
    assert.equal(beach.error, null, beach.error?.message);
    assert.equal(beach.data!.is_public, true);
    beachId = beach.data!.id as string;
    pub = await uploadFinalizedPhoto(owner.client, owner.userId, beachId, "publish");
    unpublished = await uploadFinalizedPhoto(owner.client, owner.userId, beachId, "unpublished");
    historical = await uploadFinalizedPhoto(owner.client, owner.userId, beachId, "historical");
    // Historical pending-public request: the pre-HERO-40 "request public review"
    // shape (visibility public, moderation pending), never owner-published.
    const legacyRequest = await owner.client
      .from("media_assets")
      .update({ visibility: "public" })
      .eq("id", historical.mediaId);
    assert.equal(legacyRequest.error, null, legacyRequest.error?.message);
    for (const m of [pub, unpublished]) {
      assert.deepEqual(await row(m.mediaId), {
        status: "ready", visibility: "private", moderation_status: "pending", storage_bucket: "media-private",
      });
    }
    assert.deepEqual(await row(historical.mediaId), {
      status: "ready", visibility: "public", moderation_status: "pending", storage_bucket: "media-private",
    });
  });

  it("before publication: nothing is anonymously listed or served", async () => {
    const ids = [pub.mediaId, unpublished.mediaId, historical.mediaId];
    assert.equal((await anonListed(ids)).size, 0);
    for (const id of ids) {
      assert.equal((await httpContent(id)).status, 404, `pre-publication bytes for ${id}`);
    }
    const page = await httpText(`/beaches/rincon?captureDate=${CAPTURE_DATE}`);
    observations.beachPageBeforeStatus = page.status;
    for (const id of ids) assert.ok(!page.text.includes(id), "beach page lists unpublished media");
  });

  it("anon and another account cannot publish the owner's media", async () => {
    const anonPublish = await anon.rpc("publish_owned_media", { p_media_id: pub.mediaId });
    assert.ok(anonPublish.error, "anon publish must fail");
    const otherPublish = await other.client.rpc("publish_owned_media", { p_media_id: pub.mediaId });
    assert.ok(otherPublish.error, "foreign publish must fail");
    observations.anonPublishError = anonPublish.error?.message;
    observations.otherPublishError = otherPublish.error?.message;
    const directInsert = await owner.client
      .from("owner_media_publications")
      .insert({ media_id: pub.mediaId, object_id: randomUUID(), published_at: new Date().toISOString() });
    assert.ok(directInsert.error, "clients cannot write publication receipts directly");
    assert.equal((await anonListed([pub.mediaId])).size, 0);
  });

  it("owner explicitly publishes; retry on the same media ID is idempotent", async () => {
    const first = await owner.client.rpc("publish_owned_media", { p_media_id: pub.mediaId });
    assert.equal(first.error, null, first.error?.message);
    assert.equal(first.data, pub.mediaId);
    const retry = await owner.client.rpc("publish_owned_media", { p_media_id: pub.mediaId });
    assert.equal(retry.error, null, retry.error?.message);
    assert.equal(retry.data, pub.mediaId);
    // Receipts are owner-readable only (service_role is revoked by design).
    const adminReceipts = await admin.from("owner_media_publications").select("media_id").eq("media_id", pub.mediaId);
    observations.serviceRoleReceiptRead = adminReceipts.error?.code ?? "allowed";
    const otherReceipts = await other.client.from("owner_media_publications").select("media_id").eq("media_id", pub.mediaId);
    assert.equal(otherReceipts.error, null, otherReceipts.error?.message);
    assert.equal(otherReceipts.data!.length, 0, "another account cannot see the owner's receipt");
    const receipts = await owner.client
      .from("owner_media_publications")
      .select("media_id, published_at, withdrawn_at, blocked")
      .eq("media_id", pub.mediaId);
    assert.equal(receipts.error, null, receipts.error?.message);
    assert.equal(receipts.data!.length, 1);
    assert.equal(receipts.data![0].withdrawn_at, null);
    assert.equal(receipts.data![0].blocked, false);
    const assets = await admin.from("media_assets").select("id").eq("photographer_id", owner.userId);
    assert.equal(assets.data!.length, 3, "no duplicate media rows from retry");
    // No moderator approval fabricated; bytes stay in the private bucket.
    assert.deepEqual(await row(pub.mediaId), {
      status: "ready", visibility: "private", moderation_status: "pending", storage_bucket: "media-private",
    });
  });

  it("anonymous visitor lists and retrieves the published photo through the app", async () => {
    const listed = await anonListed([pub.mediaId, unpublished.mediaId, historical.mediaId]);
    assert.deepEqual([...listed], [pub.mediaId]);
    const content = await httpContent(pub.mediaId);
    observations.publishedContent = {
      status: content.status,
      contentType: content.contentType,
      cacheControl: content.cacheControl,
      bytes: content.body.length,
    };
    assert.equal(content.status, 200);
    assert.ok(content.body.equals(pub.bytes), "served bytes equal the uploaded synthetic bytes");
    assert.match(content.contentType ?? "", /^image\/jpeg/);
    for (const s of secrets()) assert.ok(!content.headerDump.includes(s), `header leaks ${s}`);

    const page = await httpText(`/beaches/rincon?captureDate=${CAPTURE_DATE}`);
    observations.beachPageAfterStatus = page.status;
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(pub.mediaId), "beach gallery lists the published photo");
    assert.ok(!page.text.includes(unpublished.mediaId), "beach gallery lists unpublished control");
    assert.ok(!page.text.includes(historical.mediaId), "beach gallery lists historical control");
    for (const s of secrets()) assert.ok(!page.text.includes(s), `beach page leaks ${s}`);

    const viewer = await httpText(`/beaches/rincon/media/${pub.mediaId}`);
    observations.viewerStatus = viewer.status;
    observations.viewerReferencesProxy = viewer.text.includes(`/api/media/${pub.mediaId}/content`);
    assert.equal(viewer.status, 200);
    assert.ok(!viewer.text.includes("Media unavailable"), "published viewer shows the unavailable panel");
    for (const s of secrets()) assert.ok(!viewer.text.includes(s), `viewer leaks ${s}`);
  });

  it("unpublished and historical controls stay private everywhere", async () => {
    for (const m of [unpublished, historical]) {
      assert.equal((await httpContent(m.mediaId)).status, 404);
      const viewer = await httpText(`/beaches/rincon/media/${m.mediaId}`);
      observations[`viewer_${m === unpublished ? "unpublished" : "historical"}`] = viewer.status;
      assert.ok(!viewer.text.includes(m.storagePath));
      assert.ok(viewer.text.includes("Media unavailable"), "control viewer must show the unavailable panel");
      assert.ok(!viewer.text.includes(`/api/media/${m.mediaId}/content`), "control viewer references bytes");
      const otherPeek = await other.client.storage.from(MEDIA_PRIVATE_BUCKET).download(m.storagePath);
      assert.ok(otherPeek.error || !otherPeek.data, "other account cannot read private bytes");
    }
    // No public-bucket / raw-Storage shortcut, even for the published photo.
    for (const m of [pub, unpublished, historical]) {
      const raw = await anon.storage.from(MEDIA_PRIVATE_BUCKET).download(m.storagePath);
      assert.ok(raw.error || !raw.data, "anon raw Storage download must fail");
      const signed = await anon.storage.from(MEDIA_PRIVATE_BUCKET).createSignedUrl(m.storagePath, 60);
      assert.ok(signed.error || !signed.data?.signedUrl, "anon cannot mint signed URLs");
    }
    const resolve = await anon.rpc("resolve_public_gallery_storage", { p_media_id: pub.mediaId });
    assert.ok(resolve.error, "storage resolver is service-role only");
    assert.deepEqual(await row(historical.mediaId), {
      status: "ready", visibility: "public", moderation_status: "pending", storage_bucket: "media-private",
    });
  });

  it("owner withdrawal hides it again; republish on the same ID restores it", async () => {
    const withdraw = await owner.client.rpc("withdraw_owned_media_publication", { p_media_id: pub.mediaId });
    assert.equal(withdraw.error, null, withdraw.error?.message);
    assert.equal((await anonListed([pub.mediaId])).size, 0);
    assert.equal((await httpContent(pub.mediaId)).status, 404);
    const again = await owner.client.rpc("publish_owned_media", { p_media_id: pub.mediaId });
    assert.equal(again.error, null, again.error?.message);
    assert.equal((await httpContent(pub.mediaId)).status, 200);
  });

  it("prints observations", () => {
    console.log(`HERO40_OBSERVATIONS ${JSON.stringify(observations)}`);
  });
});
