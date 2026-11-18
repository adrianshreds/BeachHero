/**
 * HERO-43 + HERO-80 boundary test on a disposable local Supabase stack (`supabase start`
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
 *
 * HERO-80: the action also gets a real service-role client, which records the
 * measurement bound to the exact stored object version. The database then
 * refuses ready/publication/eligibility for any video without a current
 * binding, so the direct-RPC bypass that HERO-43 recorded as a known gap is
 * now asserted closed.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { loadStudioActions } from "./lib/load-studio-actions.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)) {
  throw new Error("HERO-43/HERO-80 duration boundary test only runs against a local disposable stack");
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

describe("HERO-43/HERO-80 trusted stored-bytes video duration on real Auth + Storage", async () => {
  const { client, userId } = await signedInAccount();
  const studio = await loadStudioActions(client, userId, admin);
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
    ["synthetic-20s-mvhd-plus-1-tick.mp4", "one movie-timescale tick over 20 s (20001/1000)"],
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

  async function identity(mediaId: string) {
    const { data, error } = await admin.rpc("trusted_media_object_identity", { p_media_id: mediaId });
    assert.equal(error, null, error?.message);
    return data as { object_id: string; object_version: string | null; object_size: number };
  }
  async function storagePath(mediaId: string) {
    const { data, error } = await admin.from("media_assets").select("storage_path").eq("id", mediaId).single();
    assert.equal(error, null, error?.message);
    return data!.storage_path as string;
  }
  const STALE = /trusted server-measured video duration is missing or stale/;

  it("HERO-80: a direct finalize_media_upload RPC of a 21 s video is refused (no trusted measurement)", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-21s.mp4"), "video/mp4");
    const direct = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
    assert.ok(direct.error, "direct finalize of an unmeasured video must be refused");
    assert.match(direct.error.message, STALE);
    assert.equal((await row(mediaId)).status, "uploading");
  });

  it("HERO-80: even a 20 s video cannot be finalized or published directly without a server measurement", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-20s.mp4"), "video/mp4");
    const direct = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
    assert.match(direct.error?.message ?? "", STALE);
    const publish = await client.rpc("publish_owned_media", { p_media_id: mediaId });
    assert.ok(publish.error, "publishing an unfinalized, unmeasured video is refused");
    assert.equal((await row(mediaId)).status, "uploading");
    assert.equal((await publicReceipt(mediaId)).publicEligible, false);
  });

  it("HERO-80: signed-in and anonymous clients cannot read identities or write measurements", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-21s.mp4"), "video/mp4");
    for (const c of [client, visitor]) {
      const idRes = await c.rpc("trusted_media_object_identity", { p_media_id: mediaId });
      assert.ok(idRes.error, "identity lookup is service-role only");
      const forged = await c.rpc("record_video_duration_verification", {
        p_media_id: mediaId,
        p_object_id: randomUUID(),
        p_object_version: null,
        p_duration_units: 1,
        p_duration_timescale: 1,
      });
      assert.ok(forged.error, "recording a measurement is service-role only");
      const table = await c.from("media_video_duration_verifications").select("media_id");
      assert.ok(table.error || (table.data ?? []).length === 0, "verification table is not readable");
    }
    assert.match((await client.rpc("finalize_media_upload", { p_media_id: mediaId })).error?.message ?? "", STALE);
  });

  it("HERO-80: the database itself refuses to record more than 20 s, accepts exactly 20 s", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-20s.mp4"), "video/mp4");
    const id = await identity(mediaId);
    const over = await admin.rpc("record_video_duration_verification", {
      p_media_id: mediaId,
      p_object_id: id.object_id,
      p_object_version: id.object_version,
      p_duration_units: 20001,
      p_duration_timescale: 1000,
    });
    assert.ok(over.error, "20001/1000 s is refused by the database");
    const exact = await admin.rpc("record_video_duration_verification", {
      p_media_id: mediaId,
      p_object_id: id.object_id,
      p_object_version: id.object_version,
      p_duration_units: 20000,
      p_duration_timescale: 1000,
    });
    assert.equal(exact.error, null, exact.error?.message);
    const finalized = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
    assert.equal(finalized.error, null, finalized.error?.message);
    assert.equal((await row(mediaId)).status, "ready");
  });

  it("HERO-80: a measurement goes stale when the stored object is overwritten before ready", async () => {
    const bytes = fixture("synthetic-20s.mp4");
    const mediaId = await prepareAndUpload(bytes, "video/mp4");
    const before = await identity(mediaId);
    const recorded = await admin.rpc("record_video_duration_verification", {
      p_media_id: mediaId,
      p_object_id: before.object_id,
      p_object_version: before.object_version,
      p_duration_units: 20000,
      p_duration_timescale: 1000,
    });
    assert.equal(recorded.error, null, recorded.error?.message);
    // Same size, same bytes: only the Storage version changes on overwrite.
    const overwrite = await client.storage
      .from("media-private")
      .upload(await storagePath(mediaId), bytes, { contentType: "video/mp4", upsert: true });
    assert.equal(overwrite.error, null, overwrite.error?.message);
    const after = await identity(mediaId);
    assert.notEqual(
      `${after.object_id}/${after.object_version}`,
      `${before.object_id}/${before.object_version}`,
      "Storage gives an overwrite a new object version",
    );
    assert.match((await client.rpc("finalize_media_upload", { p_media_id: mediaId })).error?.message ?? "", STALE);
    const late = await admin.rpc("record_video_duration_verification", {
      p_media_id: mediaId,
      p_object_id: before.object_id,
      p_object_version: before.object_version,
      p_duration_units: 20000,
      p_duration_timescale: 1000,
    });
    assert.match(late.error?.message ?? "", /changed since it was measured/, "a late write for the old version is refused");
    assert.equal((await row(mediaId)).status, "uploading");
    // The Studio action measures the current version and succeeds.
    const finalized = await studio.finalizeMediaUploadAction({ mediaId });
    assert.equal(finalized.ok, true, finalized.message);
  });

  it("HERO-80: replacing a measured 20 s upload with a 21 s file (delete + re-upload) is refused", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-20s.mp4"), "video/mp4");
    const first = await identity(mediaId);
    assert.equal(
      (await admin.rpc("record_video_duration_verification", {
        p_media_id: mediaId,
        p_object_id: first.object_id,
        p_object_version: first.object_version,
        p_duration_units: 20000,
        p_duration_timescale: 1000,
      })).error,
      null,
    );
    const path = await storagePath(mediaId);
    assert.equal((await client.storage.from("media-private").remove([path])).error, null);
    const replacement = fixture("synthetic-21s.mp4");
    // The binding names the deleted object, so the new object has no measurement.
    assert.equal(
      (await client.storage.from("media-private").upload(path, replacement, { contentType: "video/mp4" })).error,
      null,
    );
    assert.notEqual((await identity(mediaId)).object_id, first.object_id, "re-upload is a new object");
    const direct = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
    assert.ok(direct.error, "replacement is refused");
    assert.equal((await row(mediaId)).status, "uploading");
    assert.equal((await publicReceipt(mediaId)).publicEligible, false);
  });

  it("HERO-80: a published video stops being public if its stored object is replaced afterwards", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-20s.mp4"), "video/mp4");
    assert.equal((await studio.finalizeMediaUploadAction({ mediaId })).ok, true);
    assert.equal((await studio.requestMediaPublicationAction(mediaId)).ok, true);
    assert.equal((await publicReceipt(mediaId)).publicEligible, true);
    // Owners cannot overwrite a ready object (Storage policy). A trusted path can;
    // simulate it with the service role and a 21 s file.
    const replaced = await admin.storage
      .from("media-private")
      .upload(await storagePath(mediaId), fixture("synthetic-21s.mp4"), { contentType: "video/mp4", upsert: true });
    assert.equal(replaced.error, null, replaced.error?.message);
    assert.equal((await publicReceipt(mediaId)).publicEligible, false, "replacement ends public eligibility");
    const retried = await studio.requestMediaPublicationAction(mediaId);
    assert.equal(retried.ok, false, "the replaced 21 s object cannot be re-published");
    assert.equal((await publicReceipt(mediaId)).publicEligible, false);
    assert.equal((await row(mediaId)).status, "ready", "the row is kept, not deleted");
  });

  it("an owner cannot overwrite a ready video's stored bytes (existing Storage policy still holds)", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-20s.mp4"), "video/mp4");
    assert.equal((await studio.finalizeMediaUploadAction({ mediaId })).ok, true);
    const before = await identity(mediaId);
    const overwrite = await client.storage
      .from("media-private")
      .upload(await storagePath(mediaId), fixture("synthetic-21s.mp4"), { contentType: "video/mp4", upsert: true });
    assert.ok(overwrite.error, "owner overwrite of a ready object is refused");
    assert.deepEqual(await identity(mediaId), before);
  });

  it("a Studio retry on a video that is already public reports it as published and leaves it public", async () => {
    const mediaId = await prepareAndUpload(fixture("synthetic-20s.mp4"), "video/mp4");
    assert.equal((await studio.finalizeMediaUploadAction({ mediaId })).ok, true);
    assert.equal((await studio.requestMediaPublicationAction(mediaId)).ok, true);
    assert.equal((await publicReceipt(mediaId)).publicEligible, true);
    const retried = await studio.requestMediaPublicationAction(mediaId);
    assert.equal(retried.ok, true, retried.message);
    assert.equal(retried.rejection, undefined);
    const after = await publicReceipt(mediaId);
    assert.equal(after.publicEligible, true, "existing visibility is unchanged");
    assert.equal(after.receipt?.withdrawn_at ?? null, null);
  });
});
