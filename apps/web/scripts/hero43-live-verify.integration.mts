/**
 * HERO-43 live verification against a disposable local Supabase stack
 * (`supabase start` + `db reset`). Synthetic accounts (@example.test) and
 * synthetic media only. Never point this at a hosted project.
 *
 *   HERO43_VIDEO_20S=/tmp/v20.mp4 HERO43_VIDEO_21S=/tmp/v21.mp4 \
 *     node --experimental-strip-types --test scripts/hero43-live-verify.integration.mts
 *
 * Proves: email OTP sign-in, password sign-in, owner photo + video upload into
 * media-private, finalize after real bytes, cross-account isolation.
 * Records (does not assert) what the server does with a 20 s and a 21 s video:
 * no server duration verifier exists yet, so the 21 s rejection is a TODO test.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  MEDIA_PRIVATE_BUCKET,
  buildPrivateMediaPath,
} from "../src/lib/media/upload-rules.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)) {
  throw new Error("HERO-43 live verify only runs against a local disposable stack");
}
const anon =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "";
const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
assert.ok(anon && service, "local demo anon + service keys are required");

const noPersist = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, service, noPersist);
const observations: Record<string, unknown> = {};

async function otpFromMailpit(email: string): Promise<string | null> {
  try {
    const res = await fetch("http://127.0.0.1:54324/api/v1/messages?limit=50");
    if (!res.ok) return null;
    const body = (await res.json()) as {
      messages?: Array<{ ID: string; To?: Array<{ Address?: string }> }>;
    };
    const hit = (body.messages ?? []).find((m) =>
      (m.To ?? []).some((t) => (t.Address ?? "").toLowerCase() === email.toLowerCase()),
    );
    if (!hit) return null;
    const detail = await fetch(`http://127.0.0.1:54324/api/v1/message/${hit.ID}`);
    if (!detail.ok) return null;
    const msg = (await detail.json()) as { Text?: string; HTML?: string };
    return `${msg.Text ?? ""}\n${msg.HTML ?? ""}`.match(/\b(\d{6})\b/)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function otpSignIn(email: string) {
  const client = createClient(url, anon, noPersist);
  const send = await client.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true },
  });
  assert.equal(send.error, null, send.error?.message);
  const bad = await client.auth.verifyOtp({ email, token: "000000", type: "email" });
  assert.ok(bad.error, "wrong OTP must be rejected");
  let otp: string | null = null;
  for (let i = 0; i < 10 && !otp; i += 1) {
    otp = await otpFromMailpit(email);
    if (!otp) await new Promise((r) => setTimeout(r, 300));
  }
  const source = otp ? "mailpit" : "admin-generateLink";
  if (!otp) {
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    otp = link.data.properties?.email_otp ?? null;
  }
  assert.ok(otp, "expected a 6-digit OTP");
  const verify = await client.auth.verifyOtp({ email, token: otp!, type: "email" });
  assert.equal(verify.error, null, verify.error?.message);
  return { client, userId: verify.data.user!.id, otpSource: source };
}

async function rinconId(): Promise<string> {
  const { data, error } = await admin.from("beaches").select("id").eq("slug", "rincon").single();
  assert.equal(error, null, error?.message);
  return data!.id as string;
}

async function reserveUploadFinalize(
  client: SupabaseClient,
  userId: string,
  beachId: string,
  bytes: Buffer,
  mime: "image/jpeg" | "video/mp4",
) {
  const mediaId = randomUUID();
  const storagePath = buildPrivateMediaPath({ photographerId: userId, mediaId, mime });
  const reserve = await client.from("media_assets").insert({
    id: mediaId,
    photographer_id: userId,
    beach_id: beachId,
    media_type: mime.startsWith("video/") ? "video" : "photo",
    storage_bucket: MEDIA_PRIVATE_BUCKET,
    storage_path: storagePath,
    visibility: "private",
    moderation_status: "pending",
    status: "uploading",
    capture_local_date: "2026-06-01",
    declared_byte_size: bytes.length,
    content_type: mime,
  });
  assert.equal(reserve.error, null, reserve.error?.message);
  const upload = await client.storage
    .from(MEDIA_PRIVATE_BUCKET)
    .upload(storagePath, bytes, { contentType: mime, upsert: false });
  assert.equal(upload.error, null, upload.error?.message);
  const finalize = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
  const row = await admin
    .from("media_assets")
    .select("status, duration_seconds, visibility, storage_bucket")
    .eq("id", mediaId)
    .single();
  return { mediaId, storagePath, finalizeError: finalize.error?.message ?? null, row: row.data };
}

describe("HERO-43 live: sign-in, Storage upload, server duration", () => {
  const stamp = Date.now();
  let owner: Awaited<ReturnType<typeof otpSignIn>>;
  let beachId: string;

  it("email OTP sign-in creates a profile; password sign-in works after opt-in", async () => {
    const email = `hero43-owner-${stamp}@example.test`;
    owner = await otpSignIn(email);
    observations.otpSource = owner.otpSource;
    const { data: profile } = await admin
      .from("profiles")
      .select("id, display_name")
      .eq("id", owner.userId)
      .maybeSingle();
    assert.ok(profile, "profile row created on first sign-in");
    assert.equal(profile!.display_name, null, "no email-derived display name");
    const pwd = await owner.client.auth.updateUser({
      password: "SurfCode1",
      data: { password_enabled: true },
    });
    assert.equal(pwd.error, null, pwd.error?.message);
    const again = createClient(url, anon, noPersist);
    const login = await again.auth.signInWithPassword({ email, password: "SurfCode1" });
    assert.equal(login.error, null, login.error?.message);
    const wrong = await again.auth.signInWithPassword({ email, password: "WrongCode9" });
    assert.ok(wrong.error, "wrong password rejected");
    beachId = await rinconId();
  });

  it("owner photo upload reaches ready only after real bytes; others cannot read it", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from("hero43-synthetic-photo"), 0xff, 0xd9]);
    const photo = await reserveUploadFinalize(owner.client, owner.userId, beachId, jpeg, "image/jpeg");
    assert.equal(photo.finalizeError, null, photo.finalizeError ?? "");
    assert.equal(photo.row?.status, "ready");
    assert.equal(photo.row?.visibility, "private");

    const other = await otpSignIn(`hero43-other-${stamp}@example.test`);
    const peek = await other.client.storage.from(MEDIA_PRIVATE_BUCKET).download(photo.storagePath);
    assert.ok(peek.error || !peek.data, "other account cannot download private bytes");
    await other.client.storage.from(MEDIA_PRIVATE_BUCKET).remove([photo.storagePath]);
    const still = await owner.client.storage.from(MEDIA_PRIVATE_BUCKET).download(photo.storagePath);
    assert.equal(still.error, null, "owner bytes survive other account's remove attempt");
    const anonClient = createClient(url, anon, noPersist);
    const anonPeek = await anonClient.storage.from(MEDIA_PRIVATE_BUCKET).download(photo.storagePath);
    assert.ok(anonPeek.error || !anonPeek.data, "anonymous cannot download private bytes");
    const overwrite = await owner.client.storage
      .from(MEDIA_PRIVATE_BUCKET)
      .upload(photo.storagePath, Buffer.from("overwrite"), { contentType: "image/jpeg", upsert: true });
    assert.ok(overwrite.error, "finalized object cannot be overwritten");
  });

  it("20 s synthetic video uploads and finalizes (exactly 20 is allowed)", async (t) => {
    const path = process.env.HERO43_VIDEO_20S;
    if (!path) return t.skip("HERO43_VIDEO_20S not provided");
    const v20 = await reserveUploadFinalize(owner.client, owner.userId, beachId, readFileSync(path), "video/mp4");
    observations.video20 = { finalizeError: v20.finalizeError, row: v20.row };
    assert.equal(v20.finalizeError, null, v20.finalizeError ?? "");
    assert.equal(v20.row?.status, "ready");
  });

  it("21 s synthetic video: server records what finalize and publish actually do", async (t) => {
    const path = process.env.HERO43_VIDEO_21S;
    if (!path) return t.skip("HERO43_VIDEO_21S not provided");
    const v21 = await reserveUploadFinalize(owner.client, owner.userId, beachId, readFileSync(path), "video/mp4");
    const publish = v21.finalizeError
      ? null
      : await owner.client.rpc("publish_owned_media", { p_media_id: v21.mediaId });
    const after = await admin
      .from("media_assets")
      .select("status, duration_seconds, visibility, storage_bucket")
      .eq("id", v21.mediaId)
      .single();
    observations.video21 = {
      finalizeError: v21.finalizeError,
      afterFinalize: v21.row,
      publishError: publish?.error?.message ?? null,
      afterPublish: after.data,
    };
  });

  it("server rejects a 21 s video before ready/publication", { todo: "no server duration verifier exists (HERO-43 gap)" }, () => {
    const v = observations.video21 as { finalizeError: string | null; publishError: string | null } | undefined;
    assert.ok(v, "21 s observation missing");
    assert.ok(v.finalizeError || v.publishError, "21 s video was accepted by the server");
  });

  it("prints observations", () => {
    console.log(`HERO43_OBSERVATIONS ${JSON.stringify(observations)}`);
  });
});
