/**
 * HERO-43 boundary test on a disposable local Supabase stack (`supabase start`
 * + `db reset`). Synthetic @example.test account and synthetic media only.
 * Never point this at a hosted project.
 *
 *   npm run test:video-duration-live
 *
 * Runs the production Studio server actions (`app/actions/studio.ts`, loaded
 * unmodified through node:vm with TypeScript types stripped) against real
 * Auth, Postgres/RLS and Storage. Only Next's cookie session wrapper, the
 * redirect guard and cache revalidation are replaced: the action gets the
 * signed-in user's real Supabase client. Real bytes go into `media-private`,
 * and the duration check reads those stored bytes back.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { loadStudioActions } from "./lib/load-studio-actions.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)) {
  throw new Error("HERO-43 duration boundary test only runs against a local disposable stack");
}
const anon =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const service =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";

const noPersist = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, service, noPersist);
const visitor = createClient(url, anon, noPersist);

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/video-duration/${name}`, import.meta.url));

async function signedInAccount() {
  const email = `hero43-duration-${randomUUID()}@example.test`;
  const password = `Synthetic-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.equal(created.error, null, created.error?.message);
  const userId = created.data.user!.id;
  const client = createClient(url, anon, noPersist);
  const signedIn = await client.auth.signInWithPassword({ email, password });
  assert.equal(signedIn.error, null, signedIn.error?.message);
  const profile = await client.from("profiles").select("id").eq("id", userId).maybeSingle();
  assert.equal(profile.data?.id, userId, "sign-up must create the profile that grants own-media capability");
  return { client, userId };
}

describe("HERO-43 stored-bytes video duration on real Auth + Storage", async () => {
  const { client, userId } = await signedInAccount();
  const studio = await loadStudioActions(client, userId);
  const { data: beach, error: beachError } = await admin.from("beaches").select("id").eq("slug", "rincon").single();
  assert.equal(beachError, null, beachError?.message);
  const beachId = beach!.id as string;

  async function prepareAndUpload(bytes: Buffer, mimeType: string) {
    const prepared = await studio.prepareMediaUploadAction({
      beachId,
      mimeType,
      sizeBytes: bytes.length,
      captureLocalDate: "2026-06-01",
      captureTakenLocal: null,
    });
    assert.equal(prepared.ok, true, prepared.message);
    const uploaded = await client.storage
      .from(prepared.storageBucket!)
      .upload(prepared.storagePath!, bytes, { contentType: mimeType, upsert: false });
    assert.equal(uploaded.error, null, uploaded.error?.message);
    return prepared.mediaId!;
  }
  async function row(mediaId: string) {
    const { data, error } = await admin
      .from("media_assets")
      .select("status, visibility, storage_bucket, duration_seconds")
      .eq("id", mediaId)
      .single();
    assert.equal(error, null, error?.message);
    return data!;
  }
  async function publicReceipt(mediaId: string) {
    const { data, error } = await client
      .from("owner_media_publications")
      .select("media_id, withdrawn_at, blocked")
      .eq("media_id", mediaId)
      .maybeSingle();
    assert.equal(error, null, error?.message);
    const eligible = await visitor.rpc("public_media_eligible", { p_media_id: mediaId });
    // A lookup error must fail the test, never read as "not public".
    assert.equal(eligible.error, null, eligible.error?.message);
    assert.equal(typeof eligible.data, "boolean", "eligibility lookup returns a boolean");
    return { receipt: data, publicEligible: eligible.data === true };
  }

  for (const name of ["synthetic-20s.mp4", "synthetic-20s-aac.mp4", "synthetic-20s.mov"]) {
    it(`exactly 20 s (${name}) becomes ready and can be published through the Studio actions`, async () => {
      const mime = name.endsWith(".mov") ? "video/quicktime" : "video/mp4";
      const mediaId = await prepareAndUpload(fixture(name), mime);
      const finalized = await studio.finalizeMediaUploadAction({ mediaId });
      assert.equal(finalized.ok, true, finalized.message);
      assert.equal((await row(mediaId)).status, "ready");
      const published = await studio.requestMediaPublicationAction(mediaId);
      assert.equal(published.ok, true, published.message);
      const after = await publicReceipt(mediaId);
      assert.ok(after.receipt, "publication receipt created");
      assert.equal(after.publicEligible, true, "a published 20 s video is publicly eligible");
    });
  }

  for (const [name, why] of [
    ["synthetic-21s.mp4", "21 s"],
    ["synthetic-20_04s.mp4", "20.04 s"],
    ["synthetic-20s-video-21s-audio.mp4", "20 s video with a 21 s audio track"],
    ["synthetic-10s-fragmented.mp4", "fragmented MP4 (unverifiable)"],
  ] as const) {
    it(`above 20 s or unverifiable (${why}) is refused before ready and never published`, async () => {
      const mediaId = await prepareAndUpload(fixture(name), "video/mp4");
      const finalized = await studio.finalizeMediaUploadAction({ mediaId });
      assert.equal(finalized.ok, false);
      assert.equal(finalized.rejection, "video_duration");
      const r = await row(mediaId);
      assert.equal(r.status, "uploading", "the reservation is never made ready");
      assert.equal(r.visibility, "private");
      const published = await studio.requestMediaPublicationAction(mediaId);
      assert.equal(published.ok, false);
      const after = await publicReceipt(mediaId);
      assert.equal(after.receipt, null);
      assert.equal(after.publicEligible, false);
    });
  }

  it("garbage bytes declared as video/mp4 fail closed", async () => {
    const mediaId = await prepareAndUpload(Buffer.from(`not-a-video-${randomUUID()}`.repeat(32)), "video/mp4");
    const finalized = await studio.finalizeMediaUploadAction({ mediaId });
    assert.equal(finalized.ok, false);
    assert.equal(finalized.rejection, "video_duration");
    assert.equal((await row(mediaId)).status, "uploading");
  });

  it("photos are unchanged: no duration read, finalize and publish still succeed", async () => {
    const mediaId = await prepareAndUpload(Buffer.from(`synthetic-jpeg-${randomUUID()}`), "image/jpeg");
    const finalized = await studio.finalizeMediaUploadAction({ mediaId });
    assert.equal(finalized.ok, true, finalized.message);
    assert.equal(finalized.rejection, undefined);
    const published = await studio.requestMediaPublicationAction(mediaId);
    assert.equal(published.ok, true, published.message);
  });

  it("a video made ready before this check (direct RPC, 21 s) cannot be published through the Studio action and is kept", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-21s.mp4"), "video/mp4");
    const legacy = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
    assert.equal(legacy.error, null, legacy.error?.message);
    assert.equal((await row(mediaId)).status, "ready");
    const published = await studio.requestMediaPublicationAction(mediaId);
    assert.equal(published.ok, false);
    assert.equal(published.rejection, "video_duration");
    const after = await publicReceipt(mediaId);
    assert.equal(after.receipt, null);
    assert.equal(after.publicEligible, false);
    const kept = await row(mediaId);
    assert.equal(kept.status, "ready", "historical rows are not altered or deleted");
    const stored = await client.storage.from("media-private").download(
      (await admin.from("media_assets").select("storage_path").eq("id", mediaId).single()).data!.storage_path,
    );
    assert.equal(stored.error, null, "historical bytes are kept");
  });

  it("a Studio retry on a video that is already public reports it as published and leaves it public", async () => {
    // Made public before this check existed (both steps through the direct RPCs).
    const mediaId = await prepareAndUpload(fixture("synthetic-21s.mp4"), "video/mp4");
    assert.equal((await client.rpc("finalize_media_upload", { p_media_id: mediaId })).error, null);
    const direct = await client.rpc("publish_owned_media", { p_media_id: mediaId });
    assert.equal(direct.error, null, direct.error?.message);
    assert.equal((await publicReceipt(mediaId)).publicEligible, true);
    const retried = await studio.requestMediaPublicationAction(mediaId);
    assert.equal(retried.ok, true, retried.message);
    assert.equal(retried.rejection, undefined);
    const after = await publicReceipt(mediaId);
    assert.equal(after.publicEligible, true, "existing visibility is unchanged");
    assert.equal(after.receipt?.withdrawn_at ?? null, null);
  });

  it("KNOWN GAP: a direct finalize_media_upload RPC still bypasses the 20 s check", {
    todo: "closing direct-RPC finalize/publish needs a database change (revoke client execute or gate on a server-written verification); not admitted in HERO-43 scope",
  }, async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-21s.mp4"), "video/mp4");
    const direct = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
    assert.ok(direct.error, "direct finalize of a 21 s video should be refused");
  });
});
