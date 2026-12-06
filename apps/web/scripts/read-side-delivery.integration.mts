// HERO-3 read-side delivery against the disposable app and its real Storage:
// hidden attribution, rendition-only public delivery, 200/206/416 streaming,
// hide/deletion authorization on every request kind, bounded transfers and
// interrupted playback. Synthetic accounts and bytes only; everything created
// here is removed through the same account cleanup operators use.
// Kept apart from mvp.integration.mts so shared fixture changes do not touch it.
//
// Env: APP_URL, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
//      SUPABASE_SERVICE_ROLE_KEY, SUPABASE_DB_URL, BEACHHERO_AUTH_DB_URL,
//      SUPABASE_MEDIA_READER_EMAIL, SUPABASE_MEDIA_READER_PASSWORD.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { createBetterAuthSessionFixture } from "./lib/better-auth-session-fixture.mts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";
import { fixtureDatabaseUrl, loopbackOrigin, pinnedFetch } from "./lib/integration-url-policy.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";

const MB = 1_000_000;
const BIG = 150 * MB;
// Next.js route handlers always send streamed bodies chunked and drop Content-Length, so sizes are
// checked through Content-Range and the bytes themselves.
const skip = !process.env.APP_URL && "Requires the disposable app preview";
const app = skip ? "" : loopbackOrigin(process.env.APP_URL ?? "", "APP_URL");
const api = skip ? "" : loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
const database = process.env.SUPABASE_DB_URL ?? "";
const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (!skip) {
  assert.notEqual(fixtureDatabaseUrl(database).port, "54322", "Use a disposable preview stack");
  assert.ok(publishable && service, "Supabase keys are required");
}
const opts = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(api || "http://127.0.0.1:1") } };
const http = pinnedFetch(app || "http://127.0.0.1:1");
const run = randomUUID().slice(0, 8);
const BEACH = "pavones";
const DATE = "2026-11-21";

type Actor = { id: string; email: string; client: SupabaseClient; cookie: string };
type Media = { id: string; owner: string; kind: "photo" | "clip"; path: string; original: Buffer; rendition?: { path: string; bytes: Buffer; type: string } };

let fixtureSql: ReturnType<typeof createFixtureSql>;
let admin: SupabaseClient;
let guest: SupabaseClient;
let reader: SupabaseClient;
let sessions: Awaited<ReturnType<typeof createBetterAuthSessionFixture>>;
const actors: Record<string, Actor> = {};
const created: Media[] = [];
const handle = `delivery_${run}`;

async function makeActor(name: string): Promise<Actor> {
  const email = `delivery-${name}-${run}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user);
  const client = createClient(api, publishable, opts);
  await signInFixtureByEmail(admin, client, email);
  const actor = { id: data.user.id, email, client, cookie: await sessions.cookie(data.user.id, email) };
  actors[name] = actor;
  return actor;
}

async function addMedia(owner: Actor, kind: "photo" | "clip", state: "published" | "draft", original: Buffer, caption: string): Promise<Media> {
  const id = randomUUID();
  const ext = kind === "photo" ? "jpg" : "mp4";
  const type = kind === "photo" ? "image/jpeg" : "video/mp4";
  const path = `${owner.id}/${id}.${ext}`;
  fixtureSql(`insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
    values (:'id', :'owner', :'beach', :'date', :'kind', :'type', :'path', :'status',
      case when :'status' = 'published' then now() end, :'caption');`,
    { id, owner: owner.id, beach: BEACH, date: DATE, kind, type, path, status: state, caption });
  assert.ifError((await admin.storage.from("media").upload(path, original, { contentType: type })).error);
  const media: Media = { id, owner: owner.id, kind, path, original };
  created.push(media);
  return media;
}

async function addRendition(media: Media, bytes: Buffer) {
  const type = media.kind === "photo" ? "image/webp" : "video/mp4";
  const path = `${media.owner}/rendition-${randomUUID()}.${media.kind === "photo" ? "webp" : "mp4"}`;
  assert.ifError((await admin.storage.from("media").upload(path, bytes, { contentType: type })).error);
  fixtureSql(`insert into beachhero_private.media_renditions (media_id, storage_path, content_type, object_id, revision, byte_size)
    select :'media'::uuid, o.name, o.metadata->>'mimetype', o.id, o.version, (o.metadata->>'size')::bigint
    from storage.objects o where o.bucket_id = 'media' and o.name = :'path';`, { media: media.id, path });
  media.rendition = { path, bytes, type };
  return media;
}

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const photoOriginal = fixture("synthetic-photo.jpg");
const clipRendition = fixture("synthetic-clip.mp4");
const patterned = (length: number) => {
  const bytes = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) bytes[i] = i % 251;
  return bytes;
};
const getApp = (path: string, init: RequestInit & { as?: Actor } = {}) => {
  const { as, ...rest } = init;
  return http(app + path, { ...rest, headers: { ...(as ? { cookie: as.cookie } : {}), ...(rest.headers as Record<string, string> | undefined) } });
};
const media = (m: Media | string, query = "") => `/api/media/${typeof m === "string" ? m : m.id}${query}`;
const landing = (m: Media | string) => `/api/landing-clip/${typeof m === "string" ? m : m.id}`;

async function signature(response: Response) {
  const body = Buffer.from(await response.arrayBuffer()).toString("utf8");
  return {
    status: response.status, body, type: response.headers.get("content-type"),
    cache: response.headers.get("cache-control"), length: response.headers.get("content-length"),
    retry: response.headers.get("retry-after"), state: response.headers.get("x-media-state"),
  };
}

let ready: { photo: Media; clip: Media; visiblePhoto: Media; legacy: Media; legacyClip: Media; draft: Media; big: Media };
let renditionPhoto: Buffer;

before(async () => {
  if (skip) return;
  fixtureSql = createFixtureSql(database);
  admin = createClient(api, service, opts);
  guest = createClient(api, publishable, opts);
  sessions = await createBetterAuthSessionFixture(app, fixtureSql);
  reader = createClient(api, publishable, opts);
  assert.ifError((await reader.auth.signInWithPassword({
    email: process.env.SUPABASE_MEDIA_READER_EMAIL ?? "", password: process.env.SUPABASE_MEDIA_READER_PASSWORD ?? "",
  })).error);
  const owner = await makeActor("owner");
  const visible = await makeActor("visible");
  const moderator = await makeActor("moderator");
  await makeActor("other");
  assert.equal(fixtureSql("update public.profiles set is_moderator = true where id = :'id' returning id;", { id: moderator.id }), moderator.id);
  assert.equal((await visible.client.rpc("save_public_profile", { p_username: handle, p_bio: null })).data, "saved");

  renditionPhoto = await sharp({ create: { width: 96, height: 64, channels: 3, background: "teal" } }).webp().toBuffer();
  ready = {
    photo: await addRendition(await addMedia(owner, "photo", "published", photoOriginal, `Synthetic photo ${run}`), renditionPhoto),
    clip: await addRendition(await addMedia(owner, "clip", "published", randomBytes(4_000), `Synthetic clip ${run}`), clipRendition),
    visiblePhoto: await addRendition(await addMedia(visible, "photo", "published", photoOriginal, `Synthetic credited ${run}`), renditionPhoto),
    legacy: await addMedia(owner, "photo", "published", photoOriginal, `Synthetic legacy ${run}`),
    legacyClip: await addMedia(owner, "clip", "published", randomBytes(4_000), `Synthetic legacy clip ${run}`),
    draft: await addMedia(owner, "photo", "draft", photoOriginal, `Synthetic draft ${run}`),
    big: await addRendition(await addMedia(owner, "clip", "published", randomBytes(4_000), `Synthetic big ${run}`), patterned(BIG)),
  };
});

after(async () => {
  if (skip) return;
  const failures: string[] = [];
  try { await sessions?.close(); } catch { failures.push("session fixture cleanup failed"); }
  for (const [name, actor] of Object.entries(actors)) {
    try { await deleteAccountAndMedia(admin, actor.id); } catch (error) { failures.push(`${name}: ${(error as Error).message}`); }
  }
  if (failures.length) throw new Error(`cleanup failed: ${failures.join("; ")}`);
});

test("hidden attribution: no guest or non-owner read exposes the owner id or an object path", { skip, timeout: 120_000 }, async () => {
  const { photo, clip, legacy } = ready;
  const owner = actors.owner.id;
  for (const [who, client] of [["guest", guest], ["signed-in non-owner", actors.other.client]] as const) {
    for (const column of ["owner_id", "storage_path", "quarantine_path", "hidden_reason", "*"]) {
      assert.notEqual((await client.from("media").select(column).eq("id", photo.id)).error, null, `${who} can select ${column}`);
    }
    assert.notEqual((await client.from("media").select("id").eq("owner_id", owner)).error, null, `${who} can filter by owner`);
    assert.equal((await client.rpc("media_content_path", { p_media_id: photo.id })).error?.code, "PGRST202");
    const target = await client.rpc("media_delivery_target", { p_media_id: photo.id }).single();
    assert.ifError(target.error);
    const targetText = JSON.stringify(target.data);
    assert.ok(!targetText.includes(owner) && !/rendition-|\.jpg|\.webp/.test(targetText), `${who}: ${targetText}`);
    assert.equal((target.data as { state: string }).state, "ready");
    // Direct Storage: neither the original nor the rendition, not even to list the folder.
    for (const path of [photo.path, photo.rendition!.path, clip.path, clip.rendition!.path]) {
      assert.notEqual((await client.storage.from("media").download(path)).error, null, `${who} downloaded ${path}`);
      assert.notEqual((await client.storage.from("media").createSignedUrl(path, 60)).error, null, `${who} signed ${path}`);
    }
    assert.deepEqual((await client.storage.from("media").list(owner)).data ?? [], [], `${who} lists the folder`);
    // Rows the viewer may see list only the public columns.
    const rows = await client.from("media").select("id, kind, caption, status").eq("id", photo.id);
    assert.deepEqual(Object.keys(rows.data?.[0] ?? {}).sort(), ["caption", "id", "kind", "status"]);
  }
  // Even the owner reads their rows through own_media, not the owner_id column.
  assert.notEqual((await actors.owner.client.from("media").select("owner_id").eq("id", photo.id)).error, null);
  assert.equal((await actors.owner.client.rpc("own_media")).data?.length, 6);

  // Every response header and page the public sees is free of the owner id and of paths.
  const pages = [`/media/${photo.id}`, `/media/${legacy.id}`, `/gallery?beach=${BEACH}&date=${DATE}`, "/"];
  for (const as of [undefined, actors.other]) {
    for (const page of pages) {
      const response = await getApp(page, { as });
      assert.equal(response.status, 200, `${page} ${response.status}`);
      const text = await response.text();
      assert.ok(!text.includes(owner), `${page} exposes the owner id`);
      assert.ok(!text.includes(photo.path) && !text.includes(photo.rendition!.path), `${page} exposes a path`);
    }
    const bytes = await getApp(media(photo), { as, headers: { Range: "bytes=0-9" } });
    assert.equal(bytes.status, 206);
    const headers = [...bytes.headers].map(([k, v]) => `${k}: ${v}`).join("\n");
    assert.ok(!headers.includes(owner) && !headers.includes(photo.path), "headers expose owner or path");
    await bytes.arrayBuffer();
  }

  // Intentional credit still works for a visible profile, and only for it.
  const credited = await getApp(`/media/${ready.visiblePhoto.id}`, { as: actors.other });
  const html = await credited.text();
  assert.ok(html.includes(handle), "a visible profile's public credit is shown");
  assert.ok(!html.includes(actors.visible.id), "credit does not expose the account id");
  assert.deepEqual((await guest.rpc("capture_profile_credit", { p_media_id: photo.id }).maybeSingle()).data, null);
  assert.equal((await guest.rpc("capture_profile_credit", { p_media_id: ready.visiblePhoto.id }).maybeSingle<{ username: string }>()).data?.username, handle);
  assert.ok(!(await (await getApp(`/media/${photo.id}`)).text()).includes(handle));

  // The server-only reader reads renditions of published captures and nothing else.
  assert.deepEqual(Buffer.from(await (await reader.storage.from("media").download(photo.rendition!.path)).data!.arrayBuffer()), renditionPhoto);
  assert.notEqual((await reader.storage.from("media").download(photo.path)).error, null, "the reader reads an original");
  assert.notEqual((await reader.storage.from("media").download(ready.draft.path)).error, null, "the reader reads a draft");
});

test("public delivery serves the rendition, never the original, even to owners and moderators", { skip, timeout: 60_000 }, async () => {
  const { photo, clip, visiblePhoto } = ready;
  for (const as of [undefined, actors.other, actors.owner, actors.moderator]) {
    const p = await getApp(media(photo), { as });
    assert.equal(p.status, 200);
    assert.equal(p.headers.get("content-type"), "image/webp");
    assert.deepEqual(Buffer.from(await p.arrayBuffer()), renditionPhoto);
    const c = await getApp(media(clip), { as });
    assert.equal(c.headers.get("content-type"), "video/mp4");
    assert.deepEqual(Buffer.from(await c.arrayBuffer()), clipRendition);
    assert.match(c.headers.get("cache-control") ?? "", /private, no-store/);
  }
  // Landing clips are authorized as a guest and read the same rendition.
  const l = await getApp(landing(clip), { as: actors.owner });
  assert.equal(l.status, 200);
  assert.deepEqual(Buffer.from(await l.arrayBuffer()), clipRendition);
  assert.equal((await getApp(landing(photo))).status, 404, "a photo is not a landing clip");
  // Downloads use the rendition's type and extension.
  const download = await getApp(media(photo, "?download=1"), { as: actors.owner });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "image/webp");
  assert.match(download.headers.get("content-disposition") ?? "", new RegExp(`filename="beachhero-${photo.id}\\.webp"`));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), renditionPhoto);
  const clipDownload = await getApp(media(clip, "?download=1"), { as: actors.moderator });
  assert.match(clipDownload.headers.get("content-disposition") ?? "", /\.mp4"/);
  await clipDownload.arrayBuffer();
  // The shared fetch refuses redirects, so look at this one with a plain request to the app.
  const guestDownload = await fetch(app + media(photo, "?download=1"), { redirect: "manual" });
  assert.equal(guestDownload.status, 303);
  // Previews derive from the rendition and are WebP.
  for (const size of ["card", "lead"]) {
    const preview = await getApp(media(visiblePhoto, `?preview=${size}`));
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/webp");
    assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).format, "webp");
  }
  assert.equal((await getApp(media(clip, "?preview=card"))).status, 404);
});

test("a published capture awaiting its rendition is 503 preparing and the original is never a fallback", { skip }, async () => {
  const { legacy, photo } = ready;
  for (const as of [undefined, actors.other, actors.owner, actors.moderator]) {
    for (const request of [media(legacy), media(legacy, "?preview=card"), media(legacy, "?download=1")]) {
      if (request.includes("download") && !as) continue;
      const response = await getApp(request, { as, headers: { Range: "bytes=0-9" } });
      const sig = await signature(response);
      assert.equal(sig.status, 503, request);
      assert.equal(sig.state, "preparing");
      assert.ok(Number(sig.retry) > 0);
      assert.ok(!sig.body.includes(legacy.id) && sig.body.length < 200);
      assert.match(sig.cache ?? "", /no-store/);
    }
  }
  assert.equal((await getApp(landing(legacy))).status, 404, "a photo is not a landing clip");
  for (const as of [undefined, actors.owner]) {
    const clip = await getApp(landing(ready.legacyClip), { as, headers: { Range: "bytes=0-9" } });
    assert.equal(clip.status, 503);
    assert.equal(clip.headers.get("x-media-state"), "preparing");
    assert.ok(Number(clip.headers.get("retry-after")) > 0);
    await clip.arrayBuffer();
    assert.equal((await getApp(media(ready.legacyClip), { as })).status, 503);
  }
  // An unready clip answers preparing on both routes to a signed-in visitor with no relation to it,
  // to its owner and to a moderator, for the full body, a range and a download; a guest gets the same
  // on the landing route and is sent to sign in for a download.
  for (const as of [actors.other, actors.moderator, actors.owner, undefined]) {
    const requests = [
      getApp(landing(ready.legacyClip), { as }),
      getApp(landing(ready.legacyClip), { as, headers: { Range: "bytes=100-199" } }),
      getApp(media(ready.legacyClip), { as, headers: { Range: "bytes=100-199" } }),
      ...(as ? [getApp(media(ready.legacyClip, "?download=1"), { as })] : []),
    ];
    for (const response of await Promise.all(requests)) {
      const sig = await signature(response);
      assert.equal(sig.status, 503);
      assert.equal(sig.state, "preparing");
      assert.ok(Number(sig.retry) > 0);
      assert.match(sig.cache ?? "", /no-store/);
      assert.ok(!sig.body.includes(ready.legacyClip.id) && sig.body.length < 200);
    }
  }
  // Readiness is per capture: its neighbour keeps playing.
  assert.equal((await getApp(media(photo))).status, 200);
  // A draft is still the owner's to preview, from the stored file.
  const draft = await getApp(media(ready.draft), { as: actors.owner });
  assert.equal(draft.status, 200);
  assert.deepEqual(Buffer.from(await draft.arrayBuffer()), photoOriginal);
  assert.equal((await getApp(media(ready.draft), { as: actors.other })).status, 404);
  assert.equal((await getApp(media(ready.draft))).status, 404);
});

test("hidden, deleting, unknown and private captures are indistinguishable to guests and non-owners", { skip, timeout: 120_000 }, async () => {
  const owner = actors.owner;
  const hidden = await addRendition(await addMedia(owner, "photo", "published", photoOriginal, `Synthetic hidden ${run}`), renditionPhoto);
  const deleting = await addRendition(await addMedia(owner, "photo", "published", photoOriginal, `Synthetic deleting ${run}`), renditionPhoto);
  assert.equal((await getApp(media(hidden))).status, 200);
  assert.deepEqual(await hideMediaFlow(actors.moderator.client, hidden.id, "Synthetic hide"), { ok: true, result: "hidden" });
  assert.ifError((await owner.client.rpc("begin_media_deletion", { p_media_id: deleting.id })).error);
  const unknown = randomUUID();
  for (const as of [undefined, actors.other]) {
    const requests = [
      (m: Media | string) => getApp(media(m), { as }),
      (m: Media | string) => getApp(media(m), { as, headers: { Range: "bytes=0-9" } }),
      (m: Media | string) => getApp(media(m, "?download=1"), { as: as ?? actors.other }),
      (m: Media | string) => getApp(media(m, "?preview=card"), { as }),
    ];
    for (const request of requests) {
      const baseline = await signature(await request(unknown));
      assert.equal(baseline.status, 404);
      for (const target of [hidden, deleting, ready.draft]) assert.deepEqual(await signature(await request(target)), baseline);
    }
    const landingBase = await signature(await getApp(landing(unknown), { as }));
    assert.equal(landingBase.status, 404);
    for (const target of [hidden, deleting]) assert.deepEqual(await signature(await getApp(landing(target), { as })), landingBase);
  }
  // Direct reads agree.
  for (const target of [hidden, deleting]) {
    assert.deepEqual((await guest.rpc("media_delivery_target", { p_media_id: target.id })).data, []);
    assert.deepEqual((await actors.other.client.rpc("media_delivery_target", { p_media_id: target.id })).data, []);
    assert.notEqual((await reader.storage.from("media").download(target.rendition!.path)).error, null);
  }
  assert.deepEqual((await guest.rpc("media_delivery_target", { p_media_id: unknown })).data, []);
  // A moderator may still review the hidden item's stored file; the owner may not.
  const review = await getApp(media(hidden), { as: actors.moderator });
  assert.equal(review.status, 200);
  assert.deepEqual(Buffer.from(await review.arrayBuffer()), photoOriginal);
  assert.equal((await getApp(media(hidden), { as: owner })).status, 404);

  // Clips: a hidden published clip and a draft clip, with distinct synthetic originals.
  const hiddenClip = await addRendition(await addMedia(owner, "clip", "published", randomBytes(4_000), `Synthetic hidden clip ${run}`), clipRendition);
  const draftClip = await addMedia(owner, "clip", "draft", randomBytes(4_000), `Synthetic draft clip ${run}`);
  assert.deepEqual(await hideMediaFlow(actors.moderator.client, hiddenClip.id, "Synthetic hide"), { ok: true, result: "hidden" });
  const clipTargets = [hiddenClip, draftClip];

  // The saved page: after a hide (or for a draft) it is the same 404 as an unknown id, with no player,
  // image, download link, playable URL, caption, owner id or path.
  for (const as of [undefined, actors.other]) {
    const unknownPage = await getApp(`/media/${unknown}`, { as });
    assert.equal(unknownPage.status, 404);
    const unknownBody = await unknownPage.text();
    for (const target of [hidden, hiddenClip, draftClip]) {
      const page = await getApp(`/media/${target.id}`, { as });
      assert.equal(page.status, 404, `saved page of ${target.kind} is not a 404`);
      assert.equal(page.headers.get("content-type"), unknownPage.headers.get("content-type"));
      const body = await page.text();
      const player = /<(video|img|source|audio)\b/i;
      assert.equal(player.test(body), player.test(unknownBody), "the saved page renders a player or image the unknown page does not");
      // Next echoes the requested id in its route payload, so compare with that id masked.
      const masked = (text: string, id: string) => text.replaceAll(id, "<requested id>");
      for (const secret of [target.owner, target.path, target.rendition?.path ?? target.path, "download=1", `/api/media/${target.id}`, "Synthetic"]) {
        assert.ok(!body.includes(secret), `the saved page discloses ${secret === target.owner ? "the owner id" : "a private field"}`);
      }
      assert.equal(masked(body, target.id), masked(unknownBody, unknown), "the saved page differs from the unknown page");
    }
  }

  // Landing is a public route: a draft or hidden clip is the unknown 404 to everyone, owner and moderator included,
  // for the full body and for a range.
  for (const as of [undefined, actors.other, owner, actors.moderator]) {
    for (const headers of [{}, { Range: "bytes=0-9" }]) {
      const baseline = await signature(await getApp(landing(unknown), { as, headers }));
      assert.equal(baseline.status, 404);
      for (const target of clipTargets) assert.deepEqual(await signature(await getApp(landing(target), { as, headers })), baseline);
    }
  }
  // The full route denies a guest and an unrelated user the same way, for the full body and a range.
  for (const as of [undefined, actors.other]) {
    for (const headers of [{}, { Range: "bytes=0-9" }]) {
      const baseline = await signature(await getApp(media(unknown), { as, headers }));
      assert.equal(baseline.status, 404);
      for (const target of clipTargets) assert.deepEqual(await signature(await getApp(media(target), { as, headers })), baseline);
    }
  }

  // An unrelated signed-in reader asking for a download of a draft or hidden clip gets the unknown
  // id's private no-store 404, not a redirect, a preparing answer or any bytes.
  const unknownDownload = await signature(await getApp(media(unknown, "?download=1"), { as: actors.other }));
  assert.equal(unknownDownload.status, 404);
  assert.match(unknownDownload.cache ?? "", /private, no-store/);
  for (const target of clipTargets) {
    assert.deepEqual(await signature(await getApp(media(target, "?download=1"), { as: actors.other })), unknownDownload,
      `download of a ${target === draftClip ? "draft" : "hidden"} clip differs from an unknown id`);
  }

  // A moderator reviews the hidden clip's stored original inline, whole and by range, privately;
  // previews and downloads of it are refused, and the owner is denied.
  const whole = await getApp(media(hiddenClip), { as: actors.moderator });
  assert.equal(whole.status, 200);
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), hiddenClip.original);
  assert.match(whole.headers.get("cache-control") ?? "", /private, no-store/);
  const part = await getApp(media(hiddenClip), { as: actors.moderator, headers: { Range: "bytes=10-19" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 10-19/4000");
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), hiddenClip.original.subarray(10, 20));
  for (const query of ["?preview=card", "?download=1"]) {
    assert.equal((await getApp(media(hiddenClip, query), { as: actors.moderator })).status, 404, query);
  }
  assert.equal((await getApp(media(hiddenClip), { as: owner })).status, 404);

  // The owner reads their draft clip by range from the stored file; a moderator may review it too.
  for (const as of [owner, actors.moderator]) {
    const slice = await getApp(media(draftClip), { as, headers: { Range: "bytes=100-199" } });
    assert.equal(slice.status, 206);
    assert.equal(slice.headers.get("content-range"), "bytes 100-199/4000");
    assert.deepEqual(Buffer.from(await slice.arrayBuffer()), draftClip.original.subarray(100, 200));
    const tail = await getApp(media(draftClip), { as, headers: { Range: "bytes=-50" } });
    assert.equal(tail.status, 206);
    assert.deepEqual(Buffer.from(await tail.arrayBuffer()), draftClip.original.subarray(3_950));
    const beyond = await getApp(media(draftClip), { as, headers: { Range: "bytes=4000-" } });
    assert.equal(beyond.status, 416);
    assert.equal(beyond.headers.get("content-range"), "bytes */4000");
    await beyond.arrayBuffer();
    assert.equal((await getApp(media(draftClip, "?download=1"), { as })).status, 404);
  }
});

test("authorization follows a hide or deletion on every full, range, download, preview and landing request", { skip, timeout: 120_000 }, async () => {
  const owner = actors.owner;
  const clipFor = async () => addRendition(await addMedia(owner, "clip", "published", randomBytes(4_000), `Synthetic follow ${run}`), clipRendition);
  const photoFor = async () => addRendition(await addMedia(owner, "photo", "published", photoOriginal, `Synthetic follow ${run}`), renditionPhoto);
  const [hideClip, hidePhoto, deleteClip] = [await clipFor(), await photoFor(), await clipFor()];
  const live = async (m: Media, photo: boolean) => {
    assert.equal((await getApp(media(m))).status, 200);
    assert.equal((await getApp(media(m), { headers: { Range: "bytes=2-5" } })).status, 206);
    assert.equal((await getApp(media(m, "?download=1"), { as: actors.other })).status, 200);
    if (photo) {
      // Warm the in-memory preview cache; a later request must still be authorized.
      assert.equal((await getApp(media(m, "?preview=card"))).status, 200);
      assert.equal((await getApp(media(m, "?preview=card"))).status, 200);
    } else {
      assert.equal((await getApp(landing(m))).status, 200);
      assert.equal((await getApp(landing(m), { headers: { Range: "bytes=2-5" } })).status, 206);
    }
  };
  const dead = async (m: Media, photo: boolean) => {
    for (const response of [
      await getApp(media(m)), await getApp(media(m), { headers: { Range: "bytes=2-5" } }),
      await getApp(media(m, "?download=1"), { as: actors.other }),
      ...(photo ? [await getApp(media(m, "?preview=card")), await getApp(media(m, "?preview=lead"))]
        : [await getApp(landing(m)), await getApp(landing(m), { headers: { Range: "bytes=2-5" } })]),
    ]) {
      assert.equal(response.status, 404);
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      await response.arrayBuffer();
    }
  };
  await live(hideClip, false); await live(hidePhoto, true); await live(deleteClip, false);
  assert.equal((await hideMediaFlow(actors.moderator.client, hideClip.id, "Synthetic hide")).ok, true);
  assert.equal((await hideMediaFlow(actors.moderator.client, hidePhoto.id, "Synthetic hide")).ok, true);
  assert.ifError((await owner.client.rpc("begin_media_deletion", { p_media_id: deleteClip.id })).error);
  await dead(hideClip, false); await dead(hidePhoto, true); await dead(deleteClip, false);
  // The stored rendition still exists: nothing was purged, only authorization changed.
  assert.ok((await admin.storage.from("media").download(hidePhoto.rendition!.path)).data);
});

test("ranges answer 200, 206 and 416 correctly from real Storage", { skip, timeout: 60_000 }, async () => {
  const { clip } = ready;
  const size = clipRendition.length;
  const get = (range?: string, path = media(clip)) => getApp(path, { headers: range ? { Range: range } : {} });
  const cases: [string, number, number, number, string | null][] = [
    ["bytes=0-9", 206, 0, 9, `bytes 0-9/${size}`],
    ["bytes=100-199", 206, 100, 199, `bytes 100-199/${size}`],
    [`bytes=${size - 5}-`, 206, size - 5, size - 1, `bytes ${size - 5}-${size - 1}/${size}`],
    ["bytes=-10", 206, size - 10, size - 1, `bytes ${size - 10}-${size - 1}/${size}`],
    [`bytes=${size - 3}-${size + 500}`, 206, size - 3, size - 1, `bytes ${size - 3}-${size - 1}/${size}`],
    [`bytes=0-${size - 1}`, 206, 0, size - 1, `bytes 0-${size - 1}/${size}`],
  ];
  for (const path of [media(clip), landing(clip)]) {
    for (const [range, status, start, end, contentRange] of cases) {
      const response = await get(range, path);
      assert.equal(response.status, status, range);
      assert.equal(response.headers.get("content-range"), contentRange);
      assert.equal(response.headers.get("accept-ranges"), "bytes");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), clipRendition.subarray(start, end + 1), range);
    }
    for (const range of [`bytes=${size}-`, "bytes=-0", `bytes=${size + 10}-${size + 20}`]) {
      const response = await get(range, path);
      assert.equal(response.status, 416, range);
      assert.equal(response.headers.get("content-range"), `bytes */${size}`);
    }
    for (const range of ["bytes=5-2", "bytes=0-1,4-5", "items=0-4", "bytes=abc", "bytes=-"]) {
      const response = await get(range, path);
      assert.equal(response.status, 200, range);
      assert.equal(response.headers.get("content-range"), null);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), clipRendition);
    }
    const full = await get(undefined, path);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), clipRendition);
  }
});

test("published downloads resume with a stable opaque validator and If-Range", { skip, timeout: 60_000 }, async () => {
  const { clip, photo } = ready;
  const size = clipRendition.length;
  const tag = async (path: string, as?: Actor) => {
    const response = await getApp(path, { as });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    return response.headers.get("etag");
  };
  const first = await tag(media(clip));
  assert.match(first ?? "", /^"[A-Za-z0-9_-]{32}"$/);
  assert.equal(await tag(media(clip)), first, "stable across requests");
  assert.equal(await tag(media(clip, "?download=1"), actors.other), first, "the same tag for a download");
  assert.equal(await tag(landing(clip)), first, "and on the landing route");
  assert.notEqual(await tag(media(photo)), first, "another rendition has another tag");
  const leak = [...(await getApp(media(clip))).headers].map(([k, v]) => `${k}: ${v}`).join("\n");
  assert.ok(!leak.includes(actors.owner.id) && !leak.includes(clip.rendition!.path) && !/rendition-/.test(leak));

  for (const path of [media(clip), media(clip, "?download=1"), landing(clip)]) {
    const as = path.includes("download") ? actors.other : undefined;
    const resumed = await getApp(path, { as, headers: { Range: "bytes=100-", "If-Range": first! } });
    assert.equal(resumed.status, 206, path);
    assert.equal(resumed.headers.get("content-range"), `bytes 100-${size - 1}/${size}`);
    assert.equal(resumed.headers.get("etag"), first);
    assert.deepEqual(Buffer.from(await resumed.arrayBuffer()), clipRendition.subarray(100));
    for (const stale of ['"not-the-tag"', `W/${first}`, "Wed, 21 Oct 2026 07:28:00 GMT"]) {
      const restart = await getApp(path, { as, headers: { Range: "bytes=100-", "If-Range": stale } });
      assert.equal(restart.status, 200, `${path} ${stale}`);
      assert.equal(restart.headers.get("content-range"), null);
      assert.deepEqual(Buffer.from(await restart.arrayBuffer()), clipRendition);
    }
  }
});

test("a tiny range of a 150 MB object stays bounded and exact", { skip, timeout: 120_000 }, async () => {
  const { big } = ready;
  assert.equal(big.rendition!.bytes.length, BIG);
  const started = performance.now();
  for (const [range, start, end] of [
    ["bytes=75000000-75000099", 75_000_000, 75_000_099],
    ["bytes=-100", BIG - 100, BIG - 1],
    [`bytes=${BIG - 100}-`, BIG - 100, BIG - 1],
    ["bytes=0-0", 0, 0],
  ] as const) {
    for (const path of [media(big), landing(big)]) {
      const response = await getApp(path, { headers: { Range: range } });
      assert.equal(response.status, 206, range);
      assert.equal(response.headers.get("content-range"), `bytes ${start}-${end}/${BIG}`);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), big.rendition!.bytes.subarray(start, end + 1));
    }
  }
  // Eight small reads of a 150 MB object finish at once: nothing here transfers the file.
  assert.ok(performance.now() - started < 20_000, `took ${Math.round(performance.now() - started)} ms`);
  const past = await getApp(media(big), { headers: { Range: `bytes=${BIG}-` } });
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("content-range"), `bytes */${BIG}`);
});

// Holds a full-object transfer open without reading it, like a stalled player.
async function hold(path: string) {
  const controller = new AbortController();
  const response = await http(app + path, { signal: controller.signal });
  assert.equal(response.status, 200, `hold ${path}`);
  const reader = response.body!.getReader();
  const first = await reader.read();
  assert.ok(first.value && first.value.length > 0);
  return { abort: () => { controller.abort(); reader.cancel().catch(() => undefined); } };
}

test("lists, rankings and links fall back for a capture without a validated public copy", { skip, timeout: 180_000 }, async () => {
  const { photo, clip, legacy, legacyClip, visiblePhoto } = ready;
  const owner = actors.owner;
  const waiting = [legacy.id, legacyClip.id];
  const html = async (path: string, as?: Actor, locale?: string) => {
    const cookie = [as?.cookie, locale].filter(Boolean).join("; ");
    const response = await getApp(path, { headers: cookie ? { cookie } : {} });
    assert.equal(response.status, 200, path);
    return response.text();
  };

  // A damaged copy: the rendition object's revision changed after validation. It is treated like a legacy capture.
  const damaged = await addRendition(await addMedia(owner, "photo", "published", photoOriginal, `Synthetic damaged ${run}`), renditionPhoto);
  assert.equal((await getApp(media(damaged))).status, 200);
  fixtureSql(`update storage.objects set version = 'replaced-' || :'run' where bucket_id = 'media' and name = :'path' returning id;`,
    { run, path: damaged.rendition!.path });
  waiting.push(damaged.id);

  // Reactions: the not-ready clip outranks the ready one, for the week and for the 12-hour highlight.
  // Adding a Shaka to a not-ready capture is refused on the server and records nothing, so the earlier
  // votes on it are seeded straight into the disposable database (as they would pre-date the rule).
  const reactionCount = (media: string, account?: string) => Number(fixtureSql(
    `select count(*) from beachhero_private.shaka_reactions where media_id = :'media' and (:'account' = '' or account_id::text = :'account');`,
    { media, account: account ?? "" }));
  for (const who of [owner, actors.other]) {
    const refused = await who.client.rpc("set_capture_shaka", { p_media_id: legacyClip.id, p_active: true });
    assert.equal(refused.error, null);
    assert.deepEqual(refused.data, [], "a not-ready capture took a Shaka");
  }
  assert.equal(reactionCount(legacyClip.id), 0);
  for (const voter of [actors.other, actors.visible, actors.moderator]) {
    fixtureSql(`insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at)
      values (:'account', :'media', now() - interval '10 minutes') returning media_id;`, { account: voter.id, media: legacyClip.id });
  }
  const given = await owner.client.rpc("set_capture_shaka", { p_media_id: clip.id, p_active: true });
  assert.equal(given.error, null);
  assert.deepEqual(given.data, [{ shaka_count: 1, viewer_has_shaka: true }]);

  // Gallery list and count, the homepage and the ranking never offer a waiting capture.
  const listAudiences: (Actor | undefined)[] = [undefined, actors.other, owner, actors.moderator];
  for (const as of listAudiences) {
    const gallery = await html(`/gallery?beach=${BEACH}&date=${DATE}`, as);
    for (const id of waiting) assert.ok(!gallery.includes(id), `gallery lists a waiting capture to ${as ? "a signed-in viewer" : "a guest"}`);
    for (const m of [photo, clip, visiblePhoto, ready.big]) assert.ok(gallery.includes(`/media/${m.id}`), "a ready capture is missing from the gallery");
    const home = await html("/", as);
    for (const id of waiting) assert.ok(!home.includes(id), "the homepage offers a waiting capture");
  }
  const listed = (await guest.rpc("public_gallery", { p_beach_id: BEACH, p_date: DATE, p_limit: 200 })).data as { id: string }[];
  assert.ok(listed.length >= 4 && waiting.every((id) => !listed.some((row) => row.id === id)));
  const latest = (await guest.rpc("latest_public_captures", { p_limit: 50 })).data as { id: string }[];
  assert.ok(waiting.every((id) => !latest.some((row) => row.id === id)));
  const weekly = (await guest.rpc("landing_weekly_clips")).data as { beach_id: string; media_id: string; shaka_count: number }[];
  assert.equal(weekly.find((row) => row.beach_id === BEACH)?.media_id, clip.id);
  const highlight = (await guest.rpc("beach_shaka_highlight", { p_beach_id: BEACH })).data as { media_id: string }[];
  assert.equal(highlight[0]?.media_id, clip.id);
  // Public credit survives for the ready capture of a visible profile; a waiting one shows none.
  const waitingCredited = await addMedia(actors.visible, "photo", "published", photoOriginal, `Synthetic credited waiting ${run}`);
  assert.deepEqual((await guest.rpc("capture_profile_credit", { p_media_id: waitingCredited.id }).maybeSingle()).data, null);
  const profile = (await guest.rpc("public_profile", { p_username: handle }).maybeSingle<{ captures: { id: string }[] }>()).data;
  assert.deepEqual(profile?.captures.map((c) => c.id), [visiblePhoto.id]);
  const profilePage = await html(`/u/${handle}`);
  assert.ok(profilePage.includes(visiblePhoto.id) && !profilePage.includes(waitingCredited.id));
  assert.ok((await html(`/media/${visiblePhoto.id}`)).includes(handle));

  // The saved link: accessible EN and es-CR notice, no player, image, download, credit or reaction controls,
  // and nothing that discloses the owner, a path or why the copy is missing.
  for (const as of [undefined, actors.other, owner, actors.moderator]) {
    for (const id of waiting) {
      for (const [locale, text] of [[undefined, "being prepared"], ["bh-locale=es-CR", "se está preparando"]] as const) {
        const body = await html(`/media/${id}`, as, locale);
        assert.ok(body.toLowerCase().includes(text), `${id} lacks the preparing notice (${text})`);
        assert.match(body, /role="status"/);
        assert.ok(!/<(img|video|source)\b[^>]*(api\/media|landing-clip)/.test(body), "a broken player or image is rendered");
        assert.ok(!body.includes(`/api/media/${id}`) && !body.includes("download=1"), "a download or media link is rendered");
        assert.ok(!body.includes(owner.id) && !body.includes(legacy.path) && !body.includes(damaged.rendition!.path), "owner or path disclosed");
        assert.ok(!body.includes("replaced-"), "the reason is disclosed");
      }
    }
  }
  // Hidden, deleting and unknown ids remain plain 404s for guests and non-owners.
  const hidden = await addRendition(await addMedia(owner, "photo", "published", photoOriginal, `Synthetic hidden link ${run}`), renditionPhoto);
  assert.deepEqual(await hideMediaFlow(actors.moderator.client, hidden.id, "Synthetic hide"), { ok: true, result: "hidden" });
  for (const as of [undefined, actors.other]) {
    const unknown = (await getApp(`/media/${randomUUID()}`, { as })).status;
    assert.equal(unknown, 404);
    assert.equal((await getApp(`/media/${hidden.id}`, { as })).status, unknown);
  }
  // Private recovery: the owner still sees their waiting captures with their own controls.
  const mine = await html("/me", owner);
  for (const id of waiting) assert.ok(mine.includes(id), "the owner lost a waiting capture");

  // Preparing the public copy makes the same link, lists and ranking eligible at once.
  await addRendition(legacyClip, clipRendition);
  assert.equal((await getApp(media(legacyClip))).status, 200);
  assert.ok((await html(`/media/${legacyClip.id}`)).includes(`/api/media/${legacyClip.id}`));
  assert.ok((await html(`/gallery?beach=${BEACH}&date=${DATE}`)).includes(`/media/${legacyClip.id}`));
  const after = (await guest.rpc("landing_weekly_clips")).data as { beach_id: string; media_id: string }[];
  assert.equal(after.find((row) => row.beach_id === BEACH)?.media_id, legacyClip.id);
  // The earlier votes count, the refused addition never appeared, and a vote now works.
  assert.equal(reactionCount(legacyClip.id), 3);
  assert.equal(reactionCount(legacyClip.id, owner.id), 0);
  assert.deepEqual((await owner.client.rpc("set_capture_shaka", { p_media_id: legacyClip.id, p_active: true })).data,
    [{ shaka_count: 4, viewer_has_shaka: true }]);
  // Removal stays available.
  assert.deepEqual((await owner.client.rpc("set_capture_shaka", { p_media_id: legacyClip.id, p_active: false })).data,
    [{ shaka_count: 3, viewer_has_shaka: false }]);
});

test("concurrent transfers are bounded across both routes and released on cancel", { skip, timeout: 180_000 }, async () => {
  const { big, clip } = ready;
  const held: { abort(): void }[] = [];
  try {
    // 16 MiB is charged per large transfer against a shared 96 MiB budget.
    for (let i = 0; i < 5; i++) held.push(await hold(i % 2 ? landing(big) : media(big)));
    // A small read still fits while the large ones are held.
    const small = await getApp(media(big), { headers: { Range: "bytes=10-19" } });
    assert.equal(small.status, 206);
    await small.arrayBuffer();
    held.push(await hold(landing(big)));
    // The budget is now spent: further transfers on either route wait with a retry hint.
    for (const path of [media(big), landing(big), media(clip, "?download=1")]) {
      const refused = await getApp(path, { as: path.includes("download") ? actors.other : undefined });
      assert.equal(refused.status, 503, path);
      assert.ok(Number(refused.headers.get("retry-after")) >= 1);
      assert.match(refused.headers.get("cache-control") ?? "", /no-store/);
      await refused.arrayBuffer();
    }
    // Interrupted playback: cancel one stream mid-body and a waiting request succeeds.
    held.shift()!.abort();
    let admitted: Response | undefined;
    for (let i = 0; i < 50 && admitted?.status !== 200; i++) {
      admitted = await getApp(landing(big));
      if (admitted.status === 200) break;
      await admitted.arrayBuffer();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(admitted?.status, 200, "the cancelled transfer released its slot");
    await admitted!.body!.cancel();
  } finally {
    for (const transfer of held) transfer.abort();
  }
  // Everything cancelled: the full allowance is available again.
  let ok = false;
  for (let i = 0; i < 50 && !ok; i++) {
    const checks = await Promise.all(Array.from({ length: 6 }, () => getApp(media(big), { headers: { Range: "bytes=0-99" } })));
    ok = checks.every((response) => response.status === 206);
    await Promise.all(checks.map((response) => response.arrayBuffer()));
    if (!ok) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ok, "slots are released after every transfer is cancelled");
});
