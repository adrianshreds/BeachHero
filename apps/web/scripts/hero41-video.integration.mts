import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";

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

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/media/video-duration") {
      return next(new URL("../src/lib/media/video-duration.ts", import.meta.url).href, context);
    }
    return next(specifier, context);
  },
});
const { measureAndRecordVideoDuration } = await import("../src/lib/media/trusted-video-duration.ts");
const video = readFileSync(new URL("./fixtures/video-duration/synthetic-20s.mp4", import.meta.url));
const photo = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAAgACADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAYJ/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8Anu1TQ4AAAAAAAAAAAAAAD//Z", "base64");

async function upload(client: SupabaseClient, userId: string, beachId: string,
  type: "video" | "photo", date = CAPTURE_DATE) {
  const mime = type === "video" ? "video/mp4" : "image/jpeg";
  const bytes = type === "video" ? video : photo;
  const mediaId = randomUUID();
  const storagePath = buildPrivateMediaPath({ photographerId: userId, mediaId, mime });
  const reserve = await client.from("media_assets").insert({
    id: mediaId,
    photographer_id: userId,
    beach_id: beachId,
    media_type: type,
    storage_bucket: MEDIA_PRIVATE_BUCKET,
    storage_path: storagePath,
    visibility: "private",
    moderation_status: "pending",
    status: "uploading",
    capture_local_date: date,
    declared_byte_size: bytes.length,
    content_type: mime,
  });
  assert.equal(reserve.error, null, reserve.error?.message);
  const upload = await client.storage
    .from(MEDIA_PRIVATE_BUCKET)
    .upload(storagePath, bytes, { contentType: mime, upsert: false });
  assert.equal(upload.error, null, upload.error?.message);
  if (type === "video") {
    const measurement = await measureAndRecordVideoDuration(admin, client.storage, {
      mediaId, bucket: MEDIA_PRIVATE_BUCKET, path: storagePath,
      declaredByteSize: bytes.length, maxBytes: 50 * 1024 * 1024,
    });
    assert.ok(measurement.ok, JSON.stringify(measurement));
  }
  const finalize = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
  assert.equal(finalize.error, null, finalize.error?.message);
  return { mediaId, storagePath, bytes };
}

const owner = await signedInAccount(`hero41-${randomUUID()}@example.test`);
const beach = await anon.from("beaches").select("id").eq("slug", "rincon").single();
assert.equal(beach.error, null);
const {mediaId, bytes} = await upload(owner.client, owner.userId, beach.data!.id, "video");
const proxy = `/api/media/${mediaId}/content`;
const viewerPath = `/beaches/rincon/media/${mediaId}`;
const read = (path: string, headers = {}) => fetch(base + path, {headers, redirect:"manual"});
assert.equal((await read(proxy)).status, 404);
const publish = await owner.client.rpc("publish_owned_media", {p_media_id:mediaId});
assert.equal(publish.error, null, publish.error?.message);
for (const [date, expected] of [[CAPTURE_DATE,true],["2026-06-03",false]] as const) {
  const page = await read(`/beaches/rincon?captureDate=${date}`);
  assert.equal(page.status, 200);
  assert.equal((await page.text()).includes('href="' + viewerPath), expected);
}
const viewer = await read(viewerPath);
assert.equal(viewer.status, 200);
const tag = (await viewer.text()).match(/<video\b[^>]*>/i)?.[0] ?? "";
assert.ok(tag.includes('src="' + proxy + '"') && /\bcontrols\b/.test(tag) && /playsinline/i.test(tag), "viewer must render inline video controls and the authorized proxy");
for (const partial of [false,true]) {
  const res = await read(proxy, partial ? {Range:"bytes=0-1023"} : {});
  assert.equal(res.status, partial ? 206 : 200);
  assert.match(res.headers.get("content-type") ?? "", /^video\/mp4/);
  if (partial) assert.equal(res.headers.get("content-range"), `bytes 0-1023/${bytes.length}`);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(partial ? bytes.subarray(0,1024) : bytes));
}
console.log("Verified Rincon capture date inclusion, adjacent date exclusion, viewer video controls, exact full and range bytes", bytes.length);

const ids = [mediaId];
for (let i = 0; i < 26; i++) {
  const date = i === 25 ? "2026-06-03" : CAPTURE_DATE;
  const asset = await upload(owner.client, owner.userId, beach.data!.id, "photo", date);
  const publication = await owner.client.rpc("publish_owned_media", { p_media_id: asset.mediaId });
  assert.equal(publication.error, null, publication.error?.message);
  if (date === CAPTURE_DATE) ids.push(asset.mediaId);
  if (i === 0) {
    for (const partial of [false, true]) {
      const res = await read('/api/media/' + asset.mediaId + '/content', partial ? { Range: 'bytes=17-58' } : {});
      assert.equal(res.status, partial ? 206 : 200);
      assert.match(res.headers.get('content-type') ?? '', /^image\/jpeg/);
      if (partial) assert.equal(res.headers.get('content-range'), 'bytes 17-58/' + photo.length);
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), partial ? photo.subarray(17, 59) : photo);
    }
  }
}
ids.sort();
const firstPath = '/beaches/rincon?captureDate=' + CAPTURE_DATE;
const secondPath = firstPath + '&page=2';
async function htmlAt(path: string) {
  const res = await read(path);
  assert.equal(res.status, 200);
  return (await res.text()).replaceAll('&amp;', '&');
}
function pageLink(html: string, rel: string) {
  const anchor = html.match(/<a\b[^>]+>/g)?.find(tag => tag.includes('rel="' + rel + '"'));
  return anchor?.match(/href="([^"]+)"/)?.[1];
}
function resultIds(html: string) {
  return Array.from(html.matchAll(/href="\/beaches\/rincon\/media\/([a-f0-9-]+)\?/g), match => match[1]);
}
const first = await htmlAt(firstPath);
assert.deepEqual(resultIds(first), ids.slice(0, 24));
assert.equal(pageLink(first, 'next'), secondPath);
const second = await htmlAt(pageLink(first, 'next')!);
assert.deepEqual(resultIds(second), ids.slice(24));
assert.equal(pageLink(second, 'next'), undefined);
assert.equal(pageLink(second, 'prev'), firstPath);
assert.deepEqual(resultIds(await htmlAt(pageLink(second, 'prev')!)), ids.slice(0, 24));
const detail = '/beaches/rincon/media/' + ids[24] + '?captureDate=' + CAPTURE_DATE + '&page=2';
assert.ok(second.includes('href="' + detail + '"'));
assert.ok((await htmlAt(detail)).includes('href="' + secondPath + '"'));
console.log('Passed: 24 + 2 exact ordered IDs, adjacent-date control, next/previous links, page-two viewer return, anonymous JPEG and MP4 full and partial bytes.');
