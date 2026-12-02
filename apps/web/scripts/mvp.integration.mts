// End-to-end lifecycle against a real (local) Supabase: Auth, Postgres/RLS and
// Storage, plus the app's HTTP routes when APP_URL is set.
// Synthetic users and bytes only; everything created here is deleted at the end.
//
// Env: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
//      SUPABASE_SERVICE_ROLE_KEY (test setup/cleanup only), APP_URL (optional).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const appUrl = (process.env.APP_URL ?? "").replace(/\/$/, "");
if (!url || !anonKey || !serviceKey) throw new Error("Supabase env vars are required for the integration test");

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, serviceKey, opts);
const anon = createClient(url, anonKey, opts);
const run = randomUUID().slice(0, 8);
const BEACH = "pavones";
const DATE = "2026-11-21";

type Actor = { id: string; client: SupabaseClient };
const actors: Record<string, Actor> = {};

async function makeUser(name: string): Promise<Actor> {
  const email = `${name}-${run}@example.test`;
  const password = `Synthetic-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  const client = createClient(url, anonKey, opts);
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) throw signIn.error;
  return { id: data.user.id, client };
}

const photo = { id: randomUUID(), bytes: randomBytes(4096), type: "image/jpeg", ext: "jpg" };
const clip = { id: randomUUID(), bytes: randomBytes(300_000), type: "video/mp4", ext: "mp4" };
const path = (m: { id: string; ext: string }) => `${actors.photographer.id}/${m.id}.${m.ext}`;

before(async () => {
  for (const name of ["photographer", "other", "viewer", "moderator"]) actors[name] = await makeUser(name);
  const { error } = await admin.from("profiles").update({ is_moderator: true }).eq("id", actors.moderator.id);
  if (error) throw error;
});

after(async () => {
  const ids = Object.values(actors).map((a) => a.id);
  const { data: rows } = await admin.from("media").select("storage_path").in("owner_id", ids);
  const paths = (rows ?? []).map((r) => r.storage_path as string);
  for (const id of ids) {
    const { data: listed } = await admin.storage.from("media").list(id);
    for (const f of listed ?? []) paths.push(`${id}/${f.name}`);
  }
  if (paths.length) await admin.storage.from("media").remove([...new Set(paths)]);
  for (const id of ids) await admin.auth.admin.deleteUser(id);
});

test("signup creates a non-moderator profile", async () => {
  const { data } = await admin.from("profiles").select("id, is_moderator").eq("id", actors.photographer.id).single();
  assert.equal(data?.is_moderator, false);
});

test("TES-1: photographer uploads a photo and a clip as private drafts", async () => {
  const p = actors.photographer.client;
  for (const m of [photo, clip]) {
    const ins = await p.from("media").insert({
      id: m.id,
      beach_id: BEACH,
      captured_on: DATE,
      kind: m.type.startsWith("video") ? "clip" : "photo",
      content_type: m.type,
      storage_path: path(m),
      caption: `Synthetic ${m.ext} ${run}`,
    });
    assert.equal(ins.error, null, ins.error?.message);
    const up = await p.storage.from("media").upload(path(m), m.bytes, { contentType: m.type, upsert: false });
    assert.equal(up.error, null, up.error?.message);
  }
  // Retrying the upload cannot replace the bytes.
  const again = await p.storage.from("media").upload(path(photo), randomBytes(10), { contentType: photo.type, upsert: false });
  assert.notEqual(again.error, null);
  const overwrite = await p.storage.from("media").upload(path(photo), randomBytes(10), { contentType: photo.type, upsert: true });
  assert.notEqual(overwrite.error, null, "upsert must not overwrite");

  const draft = await anon.from("media").select("id").eq("id", photo.id);
  assert.deepEqual(draft.data, []);
  const draftBytes = await anon.storage.from("media").download(path(photo));
  assert.notEqual(draftBytes.error, null, "draft bytes must not be readable anonymously");
});

test("TES-1: other users cannot upload into the photographer's folder", async () => {
  const o = actors.other.client;
  const intruder = await o.storage
    .from("media")
    .upload(`${actors.photographer.id}/${randomUUID()}.jpg`, randomBytes(10), { contentType: "image/jpeg" });
  assert.notEqual(intruder.error, null);
});

test("TES-1: publish happens once even with concurrent retries", async () => {
  const p = actors.photographer.client;
  const results = await Promise.all([1, 2, 3].map(() => p.rpc("publish_media", { p_media_id: photo.id })));
  for (const r of results) assert.equal(r.error, null, r.error?.message);
  const values = results.map((r) => r.data).sort();
  assert.deepEqual(values, ["already_published", "already_published", "published"]);
  const clipPub = await p.rpc("publish_media", { p_media_id: clip.id });
  assert.equal(clipPub.data, "published");
  const row = await p.from("media").select("byte_size, status").eq("id", clip.id).single();
  assert.equal(row.data?.byte_size, clip.bytes.length);
});

test("TES-2: anonymous visitors find media by beach and date", async () => {
  const hit = await anon
    .from("media")
    .select("id, kind, caption")
    .eq("status", "published")
    .eq("beach_id", BEACH)
    .eq("captured_on", DATE);
  assert.equal(hit.error, null, hit.error?.message);
  const ids = (hit.data ?? []).map((r) => r.id);
  assert.ok(ids.includes(photo.id) && ids.includes(clip.id));

  const wrongDate = await anon.from("media").select("id").eq("beach_id", BEACH).eq("captured_on", "2026-11-22").in("id", [photo.id, clip.id]);
  assert.deepEqual(wrongDate.data, []);
  const wrongBeach = await anon.from("media").select("id").eq("beach_id", "tamarindo").in("id", [photo.id, clip.id]);
  assert.deepEqual(wrongBeach.data, []);
  const leak = await anon.from("media").select("owner_id").eq("id", photo.id);
  assert.notEqual(leak.error, null, "owner_id must not be readable anonymously");

  const bytes = await anon.storage.from("media").download(path(clip));
  assert.equal(bytes.error, null);
  assert.equal(bytes.data?.size, clip.bytes.length);
});

test("TES-2: app gallery, detail and clip playback/seek over HTTP", { skip: !appUrl && "APP_URL not set" }, async () => {
  const gallery = await fetch(`${appUrl}/gallery?beach=${BEACH}&date=${DATE}`);
  assert.equal(gallery.status, 200);
  const html = await gallery.text();
  assert.ok(html.includes(`/media/${photo.id}`) && html.includes(`/media/${clip.id}`));

  const detail = await fetch(`${appUrl}/media/${clip.id}`);
  assert.equal(detail.status, 200);
  assert.match(await detail.text(), /<video[^>]+controls/);

  const full = await fetch(`${appUrl}/api/media/${clip.id}`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  assert.equal(full.headers.get("content-type"), "video/mp4");
  assert.equal(Buffer.from(await full.arrayBuffer()).equals(clip.bytes), true);

  const seek = await fetch(`${appUrl}/api/media/${clip.id}`, { headers: { Range: "bytes=150000-150099" } });
  assert.equal(seek.status, 206);
  assert.equal(seek.headers.get("content-range"), `bytes 150000-150099/${clip.bytes.length}`);
  assert.equal(Buffer.from(await seek.arrayBuffer()).equals(clip.bytes.subarray(150000, 150100)), true);

  const tail = await fetch(`${appUrl}/api/media/${clip.id}`, { headers: { Range: "bytes=-100" } });
  assert.equal(tail.status, 206);

  const upload = await fetch(`${appUrl}/upload`, { redirect: "manual" });
  assert.ok([302, 303, 307, 308].includes(upload.status));
  assert.match(upload.headers.get("location") ?? "", /\/login\?next=%2Fupload/);
});

test("Owner-only changes: another user cannot edit or delete", async () => {
  const o = actors.other.client;
  const upd = await o.from("media").update({ caption: "vandal" }).eq("id", photo.id).select("id");
  assert.deepEqual(upd.data ?? [], []);
  const del = await o.from("media").delete().eq("id", photo.id).select("id");
  assert.deepEqual(del.data ?? [], []);
  await o.storage.from("media").remove([path(photo)]);
  const stillThere = await anon.storage.from("media").download(path(photo));
  assert.equal(stillThere.error, null, "non-owner removed the bytes");
  const status = await o.from("media").update({ status: "hidden" } as never).eq("id", photo.id);
  assert.notEqual(status.error, null);

  const own = await actors.photographer.client
    .from("media")
    .update({ caption: `Edited ${run}` })
    .eq("id", photo.id)
    .select("caption");
  assert.equal(own.data?.[0]?.caption, `Edited ${run}`);
});

test("TES-3: reports need a signed-in viewer and are one per viewer", async () => {
  const anonReport = await anon.from("reports").insert({ media_id: photo.id, reason: "spam" });
  assert.notEqual(anonReport.error, null);
  const v = actors.viewer.client;
  const first = await v.from("reports").insert({ media_id: photo.id, reason: "not_surf", details: "Synthetic" });
  assert.equal(first.error, null, first.error?.message);
  const dup = await v.from("reports").insert({ media_id: photo.id, reason: "spam" });
  assert.equal(dup.error?.code, "23505");
  const own = await actors.photographer.client.from("reports").select("id").eq("media_id", photo.id);
  assert.deepEqual(own.data, [], "owner must not see who reported them");
});

test("TES-3: only moderators hide, with a reason, idempotently", async () => {
  const notMod = await actors.viewer.client.rpc("hide_media", { p_media_id: photo.id, p_reason: "Synthetic" });
  assert.equal(notMod.error?.code, "42501");
  const m = actors.moderator.client;
  const noReason = await m.rpc("hide_media", { p_media_id: photo.id, p_reason: " " });
  assert.equal(noReason.error?.code, "22023");

  // Documented gap: a signed URL the owner minted before the hide.
  const signed = await actors.photographer.client.storage.from("media").createSignedUrl(path(photo), 60);

  const hide = await m.rpc("hide_media", { p_media_id: photo.id, p_reason: "Synthetic: not a surf photo" });
  assert.equal(hide.data, "hidden");
  const retry = await m.rpc("hide_media", { p_media_id: photo.id, p_reason: "Synthetic: not a surf photo" });
  assert.equal(retry.data, "already_hidden");

  const log = await m.from("moderation_actions").select("action, reason").eq("media_id", photo.id);
  assert.deepEqual(log.data, [{ action: "hide_media", reason: "Synthetic: not a surf photo" }]);
  const rep = await m.from("reports").select("status").eq("media_id", photo.id);
  assert.deepEqual(rep.data, [{ status: "actioned" }]);

  if (signed.data?.signedUrl) {
    const pre = await fetch(signed.data.signedUrl);
    console.log(`[known gap] pre-hide owner signed URL after hide -> HTTP ${pre.status} (expires in <=60s)`);
  }
});

test("TES-3: hidden media is gone for everyone but moderators", async () => {
  const gone = await anon.from("media").select("id").eq("id", photo.id);
  assert.deepEqual(gone.data, []);
  const bytes = await anon.storage.from("media").download(path(photo));
  assert.notEqual(bytes.error, null);

  const p = actors.photographer.client;
  const ownerBytes = await p.storage.from("media").download(path(photo));
  assert.notEqual(ownerBytes.error, null, "owner keeps no access to hidden bytes");
  const repub = await p.rpc("publish_media", { p_media_id: photo.id });
  assert.equal(repub.error?.code, "42501");
  const del = await p.from("media").delete().eq("id", photo.id).select("id");
  assert.deepEqual(del.data ?? [], []);
  const mine = await p.from("media").select("status").eq("id", photo.id).single();
  assert.equal(mine.data?.status, "hidden");

  const modBytes = await actors.moderator.client.storage.from("media").download(path(photo));
  assert.equal(modBytes.error, null, "moderator can still review hidden bytes");

  if (appUrl) {
    assert.equal((await fetch(`${appUrl}/api/media/${photo.id}`)).status, 404);
    assert.equal((await fetch(`${appUrl}/media/${photo.id}`)).status, 404);
    const html = await (await fetch(`${appUrl}/gallery?beach=${BEACH}&date=${DATE}`)).text();
    assert.equal(html.includes(`/media/${photo.id}`), false);
    assert.equal(html.includes(`/media/${clip.id}`), true);
  }
});

test("TES-3: dismissing a report leaves media public", async () => {
  await actors.viewer.client.from("reports").insert({ media_id: clip.id, reason: "other" });
  const m = actors.moderator.client;
  const { data: report } = await m.from("reports").select("id").eq("media_id", clip.id).single();
  const res = await m.rpc("dismiss_report", { p_report_id: report?.id });
  assert.equal(res.data, "dismissed");
  const still = await anon.from("media").select("id").eq("id", clip.id);
  assert.equal(still.data?.length, 1);
});

test("Owner deletes their own published clip (row, then bytes)", async () => {
  const p = actors.photographer.client;
  const del = await p.from("media").delete().eq("id", clip.id).select("id");
  assert.equal(del.data?.length, 1);
  const rm = await p.storage.from("media").remove([path(clip)]);
  assert.equal(rm.error, null);
  assert.equal(rm.data?.length, 1, "owner could not remove own orphaned bytes");
  if (appUrl) assert.equal((await fetch(`${appUrl}/api/media/${clip.id}`)).status, 404);
});
