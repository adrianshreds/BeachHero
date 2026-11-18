import assert from "node:assert/strict";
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

async function uploadVideo(
  client: SupabaseClient,
  userId: string,
  beachId: string,

) {
  const bytes = Buffer.from("AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAARSbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAA310cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAKAAAABaAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAIAAABAAAAAAL1bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAwAAAAYABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACoG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAmBzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAKAAWgBIAAAASAAAAAAAAAABFExhdmM2My4xLjEwMiBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAK/+EAGWdkAAqs2UKN+TARAAADAAEAAAMAGA8SJZYBAAZo6+PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAETwAAAAAAAAAGHN0dHMAAAAAAAAAAQAAABgAAAQAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAADIY3R0cwAAAAAAAAAXAAAAAQAACAAAAAABAAAUAAAAAAEAAAgAAAAAAQAAAAAAAAABAAAEAAAAAAEAABQAAAAAAQAACAAAAAABAAAAAAAAAAEAAAQAAAAAAQAAFAAAAAABAAAIAAAAAAEAAAAAAAAAAQAABAAAAAABAAAUAAAAAAEAAAgAAAAAAQAAAAAAAAABAAAEAAAAAAEAABQAAAAAAQAACAAAAAABAAAAAAAAAAEAAAQAAAAAAQAAEAAAAAACAAAEAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAGAAAAAEAAAB0c3RzegAAAAAAAAAAAAAAGAAAAusAAAAQAAAADQAAAA0AAAANAAAAFgAAAA8AAAANAAAADQAAABYAAAAPAAAADQAAAA0AAAAWAAAADwAAAA0AAAANAAAAFgAAAA8AAAANAAAADQAAABUAAAAPAAAADQAAABRzdGNvAAAAAAAAAAEAAASCAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2My4xLjEwMgAAAAhmcmVlAAAEV21kYXQAAAKuBgX//6rcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIyIGIzNTYwNWEgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MyBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTMgYl9weXJhbWlkPTIgYl9hZGFwdD0xIGJfYmlhcz0wIGRpcmVjdD0xIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49MTIgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAA1ZYiEABH//ufj/AptfMRxOnYY+vfW13Ki6NeHVxiFPILq7Y6o34d3DLU4FB9dgRIABewa+vEAAAAMQZokbEEP/qpVADxgAAAACUGeQniG/wCUgQAAAAkBnmF0Qz8AtoAAAAAJAZ5jakM/ALaBAAAAEkGaaEmoQWiZTAgh//6qVQA8YQAAAAtBnoZFESw3/wCUgQAAAAkBnqV0Qz8AtoEAAAAJAZ6nakM/ALaAAAAAEkGarEmoQWyZTAgh//6qVQA8YAAAAAtBnspFFSw3/wCUgQAAAAkBnul0Qz8AtoAAAAAJAZ7rakM/ALaAAAAAEkGa8EmoQWyZTAgh//6qVQA8YQAAAAtBnw5FFSw3/wCUgQAAAAkBny10Qz8AtoEAAAAJAZ8vakM/ALaAAAAAEkGbNEmoQWyZTAh///6plgDmgAAAAAtBn1JFFSw3/wCUgQAAAAkBn3F0Qz8AtoAAAAAJAZ9zakM/ALaAAAAAEUGbd0moQWyZTAhn//6eEAbNAAAAC0GflUUVLDf/AJSAAAAACQGftmpDPwC2gQ==", "base64");
  const mediaId = randomUUID();
  const storagePath = buildPrivateMediaPath({ photographerId: userId, mediaId, mime: "video/mp4" });
  const reserve = await client.from("media_assets").insert({
    id: mediaId,
    photographer_id: userId,
    beach_id: beachId,
    media_type: "video",
    storage_bucket: MEDIA_PRIVATE_BUCKET,
    storage_path: storagePath,
    visibility: "private",
    moderation_status: "pending",
    status: "uploading",
    capture_local_date: CAPTURE_DATE,
    declared_byte_size: bytes.length,
    content_type: "video/mp4",
  });
  assert.equal(reserve.error, null, reserve.error?.message);
  const upload = await client.storage
    .from(MEDIA_PRIVATE_BUCKET)
    .upload(storagePath, bytes, { contentType: "video/mp4", upsert: false });
  assert.equal(upload.error, null, upload.error?.message);
  const finalize = await client.rpc("finalize_media_upload", { p_media_id: mediaId });
  assert.equal(finalize.error, null, finalize.error?.message);
  return { mediaId, storagePath, bytes };
}

const owner = await signedInAccount(`hero41-${randomUUID()}@example.test`);
const beach = await anon.from("beaches").select("id").eq("slug", "rincon").single();
assert.equal(beach.error, null);
const {mediaId, bytes} = await uploadVideo(owner.client, owner.userId, beach.data!.id);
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
