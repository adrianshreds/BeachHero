// End-to-end lifecycle on a disposable plain PostgreSQL with local files and the real app: Better Auth sessions,
// Postgres policies, the file store, and the app's HTTP routes.
// Synthetic users and synthetic media only (a 3 s test-pattern H.264 clip and a test-pattern JPEG);
// everything created here is deleted at the end through the same account cleanup operators use.
//
// Needs Docker (postgres:17), psql, a production build (`npm run build`), and ffmpeg/ffprobe
// (REQUIRE_FFPROBE=1 to fail instead of skip when they are missing).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { takeDatabaseAuthBudget } from "../src/lib/better-auth/auth-budget.ts";
import { deleteMediaFlow } from "../src/lib/media/delete.ts";
import { hideMediaFlow } from "../src/lib/media/hide.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { createFixtures } from "./lib/fixtures.mts";
import { createOriginFetch, resolveOnOrigin } from "./lib/integration-url-policy.mts";
import { openSuite } from "./lib/suite.mts";

let suite: Awaited<ReturnType<typeof openSuite>>;
let appUrl = "";
let fixtureSql: (sql: string, values: Record<string, string>) => string;
let anon: Client;
let admin: Client;
let mediaReader: Client;
let fixtures: ReturnType<typeof createFixtures>;
const run = randomUUID().slice(0, 8);
const BEACH = "pavones";
const DATE = "2026-11-21";

type Client = ReturnType<typeof import("./lib/stack.mts").startStack> extends Promise<infer S> ? S["client"] extends { anon: () => infer C } ? C : never : never;
type Actor = { id: string; subject: string; client: Client; cookie: string };
const actors: Record<string, Actor> = {};
const cookies = new WeakMap<object, string>();

async function makeUser(name: string): Promise<Actor> {
  const made = await suite.account(name, { moderator: name === "moderator" });
  const actor = { id: made.id, subject: made.subject, client: made.client, cookie: made.cookie };
  cookies.set(actor.client, actor.cookie);
  actors[name] = actor;
  return actor;
}
/** The delete and hide flows for one client: its role for the database calls, the shared file store. */
const flowsOf = (client: Client) => ({ rpc: (fn: string, args: Record<string, unknown>) => client.rpc(fn, args), store: suite.stack.store });
const sessionCookie = async (client: Client) => cookies.get(client) as string;
const fixtureUpload = (owner: string, path: string, bytes: Buffer, type: string) => fixtures.fixtureUpload(owner, path, bytes, type);
const verifyClipFixture = (sql: unknown, publisher: unknown, owner: string, media: string) => fixtures.verifyClipFixture(sql, publisher, owner, media);

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const photo = { id: randomUUID(), bytes: fixture("synthetic-photo.jpg"), type: "image/jpeg", ext: "jpg" };
const clip = { id: randomUUID(), bytes: fixture("synthetic-clip.mp4"), type: "video/mp4", ext: "mp4" };
type PreparedFixture = NonNullable<Awaited<ReturnType<ReturnType<typeof createFixtures>["publishRenditionFixture"]>>>;
const publicCopies = new Map<string, PreparedFixture>();
async function prepare(actor: Actor, media: string) {
  const result = await fixtures.publishRenditionFixture(actor.client, actor.id, media);
  assert.ok(result);
  publicCopies.set(media, result);
  return result;
}
const prepared = (id: string) => {
  const copy = publicCopies.get(id);
  assert.ok(copy, "Missing prepared synthetic copy");
  return copy;
};

// Signed-in sessions and the service role no longer read these columns, so the evidence is read
// straight from the disposable database.
const storedPaths = (id: string) => JSON.parse(fixtureSql(
  "select row_to_json(t) from (select storage_path, quarantine_path from public.media where id = :'id') t;", { id }));
const ownedRows = (owner: string): { id: string; storage_path: string; status: string }[] => JSON.parse(fixtureSql(
  "select coalesce(json_agg(row_to_json(t)), '[]'::json) from (select id, storage_path, status from public.media where owner_id = :'owner' order by id) t;", { owner }));

const mediaToolEnv = { PATH: process.env.PATH };
const hasTool = (bin: string) => spawnSync(bin, ["-version"], { stdio: "ignore", env: mediaToolEnv }).status === 0;
const mediaTools = hasTool("ffprobe") && hasTool("ffmpeg");
const requireTools = process.env.REQUIRE_FFPROBE === "1";
if (requireTools && !mediaTools) throw new Error("REQUIRE_FFPROBE=1 but ffprobe/ffmpeg are not installed");
function ffprobe(target: string) {
  const out = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_name,codec_type,width,height:format=duration", "-of", "json", target],
    { encoding: "utf8", timeout: 30_000, env: mediaToolEnv },
  );
  assert.equal(out.status, 0, `ffprobe failed: ${out.stderr}`);
  return JSON.parse(out.stdout) as {
    streams: { codec_name: string; codec_type: string; width?: number; height?: number }[];
    format: { duration?: string };
  };
}
const path = (m: { id: string; ext: string }) => `${actors.photographer.id}/${m.id}.${m.ext}`;
// Where a completed moderator hide moves the bytes.
const hiddenPath = (m: { id: string; ext: string }) => `${actors.photographer.id}/${m.id}.hidden.${m.ext}`;

before(async () => {
  suite = await openSuite();
  appUrl = suite.app;
  fixtureSql = suite.fixtureSql;
  fixtures = createFixtures(suite.stack);
  anon = suite.guest;
  admin = suite.admin;
  mediaReader = suite.stack.client.reader();
  for (const name of ["photographer", "other", "viewer", "moderator"]) await makeUser(name);
});

after(async () => {
  const failures: string[] = [];
  for (const [name, actor] of Object.entries(actors)) {
    try {
      await deleteAccountAndMedia(suite.stack.operator, suite.stack.store, actor.id);
    } catch (e) {
      failures.push(`${name}: ${(e as Error).message}`);
    }
  }
  await suite?.close();
  if (failures.length) throw new Error(`cleanup failed: ${failures.join("; ")}`);
});

test("signup creates a non-moderator profile", async () => {
  const { id, client } = actors.photographer;
  const { data, error } = await client.from("profiles").select("id, is_moderator, username, bio").eq("id", id).single();
  assert.equal(error, null, error?.message);
  assert.equal(data?.is_moderator, false);
  assert.equal(data?.username, null);
  assert.equal(data?.bio, null);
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
    const up = await fixtureUpload(actors.photographer.id, path(m), m.bytes, m.type);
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
  assert.notEqual((await mediaReader.storage.from("media").download(path(photo))).error, null);
  if (appUrl) {
    const appFetch = createOriginFetch(appUrl);
    const ownerPreview = await appFetch(`/api/media/${photo.id}`, { headers: { cookie: await sessionCookie(p) } });
    assert.equal(ownerPreview.status, 200);
    assert.deepEqual(Buffer.from(await ownerPreview.arrayBuffer()), photo.bytes);
  }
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
  assert.equal((await p.rpc("publish_media", { p_media_id: photo.id })).error?.code, "BH001");
  await prepare(actors.photographer, photo.id);
  const retries = await Promise.all([1, 2, 3].map(() => p.rpc("publish_media", { p_media_id: photo.id })));
  for (const retry of retries) {
    assert.ifError(retry.error);
    assert.equal(retry.data, "already_published");
  }

  assert.equal((await p.rpc("publish_media", { p_media_id: clip.id })).error?.code, "BH001");
  await verifyClipFixture(fixtureSql, p, actors.photographer.id, clip.id);
  assert.equal((await p.rpc("publish_media", { p_media_id: clip.id })).error?.code, "BH001");
  await prepare(actors.photographer, clip.id);
  const row = await p.from("media").select("byte_size, status").eq("id", clip.id).single();
  assert.equal(row.data?.byte_size, clip.bytes.length);
});

test("HERO-1: stored originals are immutable, so a same-path replacement is refused and measured evidence cannot go stale", async () => {
  const photographer = actors.photographer;
  const id = randomUUID();
  const relative = `${photographer.id}/${id}.mp4`;
  assert.ifError((await photographer.client.from("media").insert({
    id, kind: "clip", content_type: clip.type, storage_path: relative, beach_id: BEACH, captured_on: "2000-01-01",
  })).error);
  assert.ifError((await fixtureUpload(photographer.id, relative, clip.bytes, clip.type)).error);
  // The same path cannot be written again, with or without upsert, by the owner or by the operator.
  assert.notEqual((await fixtureUpload(photographer.id, relative, randomBytes(clip.bytes.length), clip.type)).error, null);
  assert.notEqual((await admin.storage.from("media").upload(relative, randomBytes(clip.bytes.length), { contentType: clip.type })).error, null);
  assert.notEqual((await admin.storage.from("media").upload(relative, randomBytes(10), { contentType: clip.type, upsert: true })).error, null);
  await verifyClipFixture(fixtureSql, photographer.client, photographer.id, id);
  const stored = await admin.storage.from("media").download(relative);
  assert.deepEqual(Buffer.from(await stored.data!.arrayBuffer()), clip.bytes);
  assert.equal((await photographer.client.rpc("publish_media", { p_media_id: id })).error?.code, "BH001");
  await prepare(photographer, id);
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

  const bytes = await mediaReader.storage.from("media").download(prepared(clip.id).path);
  assert.equal(bytes.error, null);
  assert.equal(bytes.data?.size, prepared(clip.id).bytes.length);
});

test("HERO-3: only the scoped reader can download published bytes directly", async () => {
  for (const client of [anon, ...Object.values(actors).map(({ client }) => client)]) {
    const download = await client.storage.from("media").download(path(photo));
    assert.notEqual(download.error, null, "ordinary and moderator sessions must use the app for published bytes");
  }
  for (const client of [mediaReader, anon, ...Object.values(actors).map(({ client }) => client)]) {
    const signed = await client.storage.from("media").createSignedUrl(path(photo), 60);
    assert.notEqual(signed.error, null, "no client should be able to create a direct signed download");
  }
  const bucket = mediaReader.storage.from("media");
  const listed = await bucket.list(actors.photographer.id);
  assert.deepEqual(listed.data ?? [], []);
  const removed = await bucket.remove([path(photo)]);
  assert.deepEqual(removed.data ?? [], []);
  const moved = await bucket.move(path(photo), path({ id: randomUUID(), ext: "jpg" }));
  assert.notEqual(moved.error, null);
  const attemptToDelete = await mediaReader.rpc("begin_media_deletion", { p_media_id: photo.id });
  assert.equal(attemptToDelete.error?.code, "42501");
  const report = await mediaReader.from("reports").insert({ media_id: photo.id, reason: "other" });
  assert.equal(report.error?.code, "42501");
  assert.notEqual((await bucket.download(path(photo))).error, null);
  const copy = prepared(photo.id);
  const visible = await mediaReader.rpc("published_media_rendition", { p_media_id: photo.id });
  assert.ifError(visible.error);
  assert.equal(visible.data?.[0].storage_path, copy.path);
  assert.equal(visible.data?.[0].byte_size, copy.bytes.length);
  const allowed = await bucket.download(copy.path);
  assert.equal(allowed.error, null, allowed.error?.message);
  assert.deepEqual(Buffer.from(await allowed.data!.arrayBuffer()), copy.bytes);
});

test("TES-2: app gallery, wrong date/beach, detail and clip playback/seek over HTTP", async () => {
  const gallery = await fetch(`${appUrl}/gallery?beach=${BEACH}&date=${DATE}`);
  assert.equal(gallery.status, 200);
  const html = await gallery.text();
  assert.ok(html.includes(`/media/${photo.id}`) && html.includes(`/media/${clip.id}`), "gallery is missing the published items");

  const wrongDate = await (await fetch(`${appUrl}/gallery?beach=${BEACH}&date=2026-11-22`)).text();
  assert.equal(wrongDate.includes(`/media/${photo.id}`) || wrongDate.includes(`/media/${clip.id}`), false, "wrong date shows media");
  const wrongBeach = await (await fetch(`${appUrl}/gallery?beach=tamarindo&date=${DATE}`)).text();
  assert.equal(wrongBeach.includes(`/media/${photo.id}`) || wrongBeach.includes(`/media/${clip.id}`), false, "wrong beach shows media");

  const photoPage = await fetch(`${appUrl}/media/${photo.id}`);
  assert.equal(photoPage.status, 200);
  assert.match(await photoPage.text(), new RegExp(`<img[^>]+src="/api/media/${photo.id}"`));
  const clipPage = await fetch(`${appUrl}/media/${clip.id}`);
  assert.equal(clipPage.status, 200);
  const clipHtml = await clipPage.text();
  assert.match(clipHtml, /<video[^>]+controls/);
  assert.ok(clipHtml.includes(`/api/media/${clip.id}`));

  const publicClip = prepared(clip.id).bytes;
  const img = await fetch(`${appUrl}/api/media/${photo.id}`);
  assert.equal(img.status, 200);
  assert.match(img.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(img.headers.get("content-type"), "image/webp");
  assert.equal(Buffer.from(await img.arrayBuffer()).equals(prepared(photo.id).bytes), true);

  const preview = await fetch(`${appUrl}/api/media/${photo.id}?preview=card`);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "image/webp");
  assert.match(preview.headers.get("cache-control") ?? "", /private, no-store/);
  assert.equal((await fetch(`${appUrl}/api/media/${clip.id}?preview=card`)).status, 404, "clips have no preview");
  assert.equal((await fetch(`${appUrl}/api/media/${photo.id}?preview=huge`)).status, 400);

  const full = await fetch(`${appUrl}/api/media/${clip.id}`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  assert.equal(full.headers.get("content-type"), "video/mp4");
  assert.equal(Buffer.from(await full.arrayBuffer()).equals(publicClip), true);

  const mid = Math.floor(publicClip.length / 2);
  const seek = await fetch(`${appUrl}/api/media/${clip.id}`, { headers: { Range: `bytes=${mid}-${mid + 99}` } });
  assert.equal(seek.status, 206);
  assert.match(seek.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(seek.headers.get("content-range"), `bytes ${mid}-${mid + 99}/${publicClip.length}`);
  assert.equal(Buffer.from(await seek.arrayBuffer()).equals(publicClip.subarray(mid, mid + 100)), true);

  const tail = await fetch(`${appUrl}/api/media/${clip.id}`, { headers: { Range: "bytes=-100" } });
  assert.equal(tail.status, 206);
  assert.equal(Buffer.from(await tail.arrayBuffer()).equals(publicClip.subarray(publicClip.length - 100)), true);

  const upload = await fetch(`${appUrl}/upload`, { redirect: "manual" });
  assert.ok([302, 303, 307, 308].includes(upload.status));
  assert.match(upload.headers.get("location") ?? "", /\/login\?next=%2Fupload/);
});

test(
  "TES-2: real playback and seek through the app's media route (ffprobe/ffmpeg)",
  { skip: !mediaTools && !requireTools && "ffprobe/ffmpeg not installed" },
  async () => {
    const clipInfo = ffprobe(`${appUrl}/api/media/${clip.id}`);
    const video = clipInfo.streams.find((st) => st.codec_type === "video");
    assert.equal(video?.codec_name, "h264");
    assert.equal(video?.width, 320);
    assert.equal(video?.height, 180);
    const duration = Number(clipInfo.format.duration);
    assert.ok(duration > 2.5 && duration < 3.5, `unexpected duration ${duration}`);

    // Seek to 2 s and decode a frame: the player needs Range reads for this.
    const seek = spawnSync(
      "ffmpeg",
      ["-v", "error", "-ss", "2", "-i", `${appUrl}/api/media/${clip.id}`, "-frames:v", "1", "-f", "null", "-"],
      { encoding: "utf8", timeout: 30_000, env: mediaToolEnv },
    );
    assert.equal(seek.status, 0, `seek decode failed: ${seek.stderr}`);

    const photoInfo = ffprobe(`${appUrl}/api/media/${photo.id}`);
    assert.equal(photoInfo.streams[0]?.codec_name, "webp");
    assert.equal(photoInfo.streams[0]?.width, 320);
    assert.equal(photoInfo.streams[0]?.height, 180);
  },
);

test("Owner-only changes: another user cannot edit or delete", async () => {
  const o = actors.other.client;
  const upd = await o.from("media").update({ caption: "vandal" }).eq("id", photo.id).select("id");
  assert.deepEqual(upd.data ?? [], []);
  const del = await o.from("media").delete().eq("id", photo.id).select("id");
  assert.notEqual(del.error, null, "direct row deletion must be refused");
  const begin = await o.rpc("begin_media_deletion", { p_media_id: photo.id });
  assert.equal(begin.error?.code, "P0002");
  const finish = await o.rpc("finish_media_deletion", { p_media_id: photo.id });
  assert.equal(finish.error?.code, "P0002");
  const rm = await o.storage.from("media").remove([path(photo)]);
  assert.deepEqual(rm.data ?? [], []);
  const ownerDirect = await actors.photographer.client.from("media").delete().eq("id", photo.id).select("id");
  assert.notEqual(ownerDirect.error, null, "owners delete only through the deletion RPCs");
  const stillThere = await mediaReader.storage.from("media").download(prepared(photo.id).path);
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

test("TES-3: only moderators hide, with a reason, idempotently, and the original Storage path is cleared", async () => {
  const notMod = await actors.viewer.client.rpc("hide_media", { p_media_id: photo.id, p_reason: "Synthetic" });
  assert.equal(notMod.error?.code, "42501");
  assert.deepEqual(await hideMediaFlow(flowsOf(actors.viewer.client), photo.id, "Synthetic"), {
    ok: false,
    stage: "hide",
    code: "forbidden",
  });
  const m = actors.moderator.client;
  const noReason = await m.rpc("hide_media", { p_media_id: photo.id, p_reason: " " });
  assert.equal(noReason.error?.code, "22023");

  assert.deepEqual(await hideMediaFlow(flowsOf(m), photo.id, "Synthetic: not a surf photo"), { ok: true, result: "hidden" });
  assert.deepEqual(await hideMediaFlow(flowsOf(m), photo.id, "Synthetic: not a surf photo"), {
    ok: true,
    result: "already_hidden",
  });

  const log = await m.from("moderation_actions").select("action, reason, media_owner_id").eq("media_id", photo.id);
  assert.deepEqual(log.data, [
    { action: "hide_media", reason: "Synthetic: not a surf photo", media_owner_id: actors.photographer.id },
  ]);
  const rep = await m.from("reports").select("status").eq("media_id", photo.id);
  assert.deepEqual(rep.data, [{ status: "actioned" }]);
  const row = { data: storedPaths(photo.id) };
  assert.deepEqual(row.data, { storage_path: hiddenPath(photo), quarantine_path: hiddenPath(photo) });

  const original = await admin.storage.from("media").list(actors.photographer.id, { search: `${photo.id}.${photo.ext}` });
  assert.equal(original.error, null, original.error?.message);
  assert.deepEqual(original.data, [], "the original object is gone from Storage");
  // Moderator review can read hidden bytes but cannot mint a direct link.
  for (const client of [mediaReader, anon, ...Object.values(actors).map(({ client }) => client)]) {
    for (const target of [path(photo), hiddenPath(photo)]) {
      const fresh = await client.storage.from("media").createSignedUrl(target, 60);
      assert.notEqual(fresh.error, null, `signed a link to hidden bytes at ${target}`);
    }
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
  const mine = await p.from("media").select("status").eq("id", photo.id).single();
  assert.equal(mine.data?.status, "hidden");

  for (const target of [path(photo), hiddenPath(photo)]) {
    assert.notEqual((await anon.storage.from("media").download(target)).error, null);
    assert.notEqual((await p.storage.from("media").download(target)).error, null, "owner keeps no access to hidden bytes");
    assert.notEqual((await mediaReader.storage.from("media").download(target)).error, null, "reader keeps no access to hidden bytes");
  }

  const modBytes = await actors.moderator.client.storage.from("media").download(hiddenPath(photo));
  assert.equal(modBytes.error, null, "moderator can still review hidden bytes");
  assert.deepEqual(Buffer.from(await modBytes.data!.arrayBuffer()), photo.bytes);
  const oldPath = await actors.moderator.client.storage.from("media").download(path(photo));
  assert.notEqual(oldPath.error, null, "nothing is left at the path earlier links pointed to");

  if (appUrl) {
    const hiddenRange = await fetch(`${appUrl}/api/media/${photo.id}`, { headers: { Range: "bytes=0-31" } });
    assert.equal(hiddenRange.status, 404);
    assert.match(hiddenRange.headers.get("cache-control") ?? "", /no-store/);
    assert.equal((await fetch(`${appUrl}/media/${photo.id}`)).status, 404);
    // The card preview was generated while published; no cached copy may be served now.
    const appFetch = createOriginFetch(appUrl);
    for (const client of [null, p, actors.moderator.client]) {
      const headers: Record<string, string> = client ? { cookie: await sessionCookie(client) } : {};
      assert.equal((await appFetch(`/api/media/${photo.id}?preview=card`, { headers })).status, 404);
    }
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

test("Owner deletes their hidden photo; a failed Storage step is recoverable and never reported as done", async () => {
  const p = actors.photographer.client;
  const m = actors.moderator.client;

  const begin = await p.rpc("begin_media_deletion", { p_media_id: photo.id });
  assert.equal(begin.error, null, begin.error?.message);
  assert.equal(begin.data, hiddenPath(photo));

  // Storage step skipped (simulates a failed removal): finishing is refused.
  const early = await p.rpc("finish_media_deletion", { p_media_id: photo.id });
  assert.equal(early.error?.code, "55000", "finish must refuse while the bytes exist");
  const pending = await p.from("media").select("deleting_at").eq("id", photo.id).single();
  assert.ok(pending.data?.deleting_at, "row must stay, marked for deletion");
  assert.deepEqual((await anon.from("media").select("id").eq("id", photo.id)).data, []);
  const modBytes = await m.storage.from("media").download(hiddenPath(photo));
  assert.notEqual(modBytes.error, null, "bytes being deleted are no longer served to moderators");
  // Starting deletion gives the owner no way to read or re-share hidden bytes.
  assert.notEqual((await p.storage.from("media").download(hiddenPath(photo))).error, null);
  assert.notEqual((await p.storage.from("media").createSignedUrl(hiddenPath(photo), 60)).error, null);

  // Someone else trying the Storage step removes nothing and finishing still refuses.
  const intruder = await actors.other.client.storage.from("media").remove([hiddenPath(photo)]);
  assert.deepEqual(intruder.data ?? [], []);
  assert.equal((await p.rpc("finish_media_deletion", { p_media_id: photo.id })).error?.code, "55000");

  // The owner's retry runs the full flow and only then reports success.
  assert.deepEqual(await deleteMediaFlow(flowsOf(p), photo.id), { ok: true, result: "deleted" });
  for (const target of [path(photo), hiddenPath(photo)]) {
    const bytes = await admin.storage.from("media").download(target);
    assert.notEqual(bytes.error, null, "stored file must be gone");
  }
  const deletedRow = await p.from("media").select("id").eq("id", photo.id);
  assert.equal(deletedRow.error, null, deletedRow.error?.message);
  assert.deepEqual(deletedRow.data, []);
  assert.deepEqual(await deleteMediaFlow(flowsOf(p), photo.id), { ok: true, result: "already_deleted" });

  // The moderation audit outlives the media.
  const log = await m.from("moderation_actions").select("action, media_owner_id").eq("media_id", photo.id);
  assert.deepEqual(log.data, [{ action: "hide_media", media_owner_id: actors.photographer.id }]);
  if (appUrl) assert.equal((await fetch(`${appUrl}/media/${photo.id}`)).status, 404);
});

test("Owner deletes their published clip through the full flow", async () => {
  const p = actors.photographer.client;
  assert.deepEqual(await deleteMediaFlow(flowsOf(p), clip.id), { ok: true, result: "deleted" });
  const bytes = await admin.storage.from("media").download(path(clip));
  assert.notEqual(bytes.error, null);
  assert.deepEqual((await anon.from("media").select("id").eq("id", clip.id)).data, []);
  if (appUrl) {
    assert.equal((await fetch(`${appUrl}/api/media/${clip.id}`)).status, 404);
    const html = await (await fetch(`${appUrl}/gallery?beach=${BEACH}&date=${DATE}`)).text();
    assert.equal(html.includes(`/media/${clip.id}`), false);
  }
});

test("Account cleanup removes an owner with hidden media, keeps the audit", async () => {
  const leaver = await makeUser("leaver");
  const item = { id: randomUUID(), ext: "jpg" };
  const itemPath = `${leaver.id}/${item.id}.jpg`;
  const ins = await leaver.client.from("media").insert({
    id: item.id,
    beach_id: BEACH,
    captured_on: DATE,
    kind: "photo",
    content_type: "image/jpeg",
    storage_path: itemPath,
  });
  assert.equal(ins.error, null, ins.error?.message);
  const up = await fixtureUpload(leaver.id, itemPath, photo.bytes, "image/jpeg");
  assert.equal(up.error, null, up.error?.message);
  await prepare(leaver, item.id);
  const hide = await actors.moderator.client.rpc("hide_media", { p_media_id: item.id, p_reason: "Synthetic cleanup check" });
  assert.equal(hide.data, "hidden");

  // Deleting the account directly is refused while it owns media, so bytes can't be orphaned.
  const direct = await suite.stack.operator.query("delete from beachhero_private.accounts where id = $1", [leaver.id]).then(() => null, (error: Error) => error);
  assert.notEqual(direct, null, "account with media must not be deletable directly");
  const fields = await admin.from("media").select("storage_path").eq("owner_id", leaver.id);
  assert.equal(fields.error, null, fields.error?.message);
  assert.deepEqual(fields.data, [{ storage_path: itemPath }]);

  const unmarked = await admin.rpc("finish_account_media_deletion", { p_user_id: leaver.id });
  assert.equal(unmarked.error?.code, "55000");
  const marked = await admin.rpc("begin_account_deletion", { p_user_id: leaver.id });
  assert.equal(marked.data, 1, marked.error?.message);
  for (const rpc of ["begin_media_deletion", "finish_media_deletion"]) {
    assert.equal((await leaver.client.rpc(rpc, { p_media_id: item.id })).error?.code, "42501");
  }
  const hasFile = await admin.rpc("finish_account_media_deletion", { p_user_id: leaver.id });
  assert.equal(hasFile.error?.code, "55000");
  assert.match(hasFile.error?.message ?? "", /files remain/);

  const report = await deleteAccountAndMedia(suite.stack.operator, suite.stack.store, leaver.id);
  assert.equal(report.mediaRows, 1);
  assert.equal(report.accountDeleted, true);
  assert.deepEqual((await admin.from("media").select("storage_path").eq("owner_id", leaver.id)).data, []);
  assert.deepEqual((await admin.storage.from("media").list(leaver.id)).data ?? [], []);
  const gone = await suite.stack.operator.query('select 1 from better_auth."user" where id = $1', [leaver.subject]);
  assert.equal(gone.rowCount, 0, "the sign-in user must be gone");
  const log = await actors.moderator.client.from("moderation_actions").select("media_owner_id").eq("media_id", item.id);
  assert.deepEqual(log.data, [{ media_owner_id: leaver.id }]);

  // Re-running the cleanup is harmless.
  const again = await deleteAccountAndMedia(suite.stack.operator, suite.stack.store, leaver.id);
  assert.equal(again.mediaRows, 0);
  delete actors.leaver;
});

// A normal upload (draft row, bytes, publish) as one owner. Returns how far it got.
async function uploadOnce(owner: Actor): Promise<"published" | "draft_refused" | "bytes_refused" | "publish_refused" | "error"> {
  try {
    const id = randomUUID();
    const target = `${owner.id}/${id}.jpg`;
    const ins = await owner.client.from("media").insert({
      id,
      beach_id: BEACH,
      captured_on: DATE,
      kind: "photo",
      content_type: "image/jpeg",
      storage_path: target,
    });
    if (ins.error) return "draft_refused";
    const up = await fixtureUpload(owner.id, target, photo.bytes, "image/jpeg");
    if (up.error) return "bytes_refused";
    try {
      await prepare(owner, id);
      return "published";
    } catch {
      return "publish_refused";
    }
  } catch {
    return "error";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("TES-3: account cleanup racing the owner's own uploads settles to zero; another owner keeps their media", async (t) => {
  const control = await makeUser("control");
  assert.equal(await uploadOnce(control), "published");
  const controlBefore = ownedRows(control.id);
  assert.equal(controlBefore.length, 1);

  // Several rounds, each starting the cleanup at a different point of an
  // ongoing stream of uploads, so every cleanup step overlaps some upload step.
  const delays = [0, 20, 40, 80, 150, 300];
  const problems: string[] = [];
  for (const [round, delay] of delays.entries()) {
    const racer = await makeUser(`racer${round}`);
    assert.equal(await uploadOnce(racer), "published");

    let cleanupStarted = false;
    let cleanupRunning = true;
    let overlapped = 0; // uploads that started before the cleanup ended and ended after it started
    const outcomes: string[] = [];
    const worker = async () => {
      // Keep uploading while the cleanup runs, then try once more after it.
      while (cleanupRunning) {
        const out = await uploadOnce(racer);
        if (cleanupStarted) overlapped += 1;
        outcomes.push(out);
      }
      outcomes.push(`after:${await uploadOnce(racer)}`);
    };
    const workers = [worker(), worker(), worker(), worker()];
    const controlDuring = uploadOnce(control);
    await sleep(delay);
    cleanupStarted = true;
    let cleanupError: string | null = null;
    try {
      await deleteAccountAndMedia(suite.stack.operator, suite.stack.store, racer.id);
    } catch (e) {
      cleanupError = (e as Error).message;
    } finally {
      cleanupRunning = false;
    }
    await Promise.all(workers);
    assert.equal(await controlDuring, "published", "the control owner's concurrent upload must succeed");

    // Settled state for the deleted owner.
    const rows = (await admin.from("media").select("storage_path").eq("owner_id", racer.id)).data?.length ?? -1;
    const files = (await admin.storage.from("media").list(racer.id, { limit: 1000 })).data?.length ?? -1;
    // Gone means the sign-in user and the canonical account are both removed.
    const lookup = await suite.stack.operator.query(
      'select (select count(*) from better_auth."user" where id = $1)::int as users, (select count(*) from beachhero_private.accounts where id = $2)::int as accounts',
      [racer.subject, racer.id]);
    const auth = JSON.stringify(lookup.rows[0]);
    const userGone = lookup.rows[0].users === 0 && lookup.rows[0].accounts === 0;
    const summary = { round, delay, cleanupError, rows, files, auth, overlapped, outcomes: tally(outcomes) };
    t.diagnostic(JSON.stringify(summary));
    if (overlapped === 0 || cleanupError || rows !== 0 || files !== 0 || !userGone || outcomes.some((o) => o === "after:published")) {
      problems.push(JSON.stringify(summary));
    } else {
      delete actors[`racer${round}`];
    }
  }

  // The control owner's media is intact: same rows, published, bytes readable.
  const controlAfter = ownedRows(control.id);
  assert.equal(controlAfter.length, 1 + delays.length, "control owner keeps the item from before and one per round");
  for (const row of controlAfter) {
    assert.equal(row.status, "published");
    const bytes = await mediaReader.storage.from("media").download(prepared(row.id).path);
    assert.equal(bytes.error, null, bytes.error?.message);
    const stored = Buffer.from(await bytes.data!.arrayBuffer());
    assert.deepEqual(stored, prepared(row.id).bytes);
  }
  const controlFiles = (await admin.storage.from("media").list(control.id, { limit: 1000 })).data ?? [];
  assert.equal(controlFiles.length, controlAfter.length * 2, "both copies of each control upload remain");
  assert.deepEqual(controlFiles.map((f) => `${control.id}/${f.name}`).sort(), controlAfter.flatMap((r) => [r.storage_path, prepared(r.id).path]).sort(), "control files match control rows");
  assert.ok(controlAfter.some((r) => r.id === controlBefore[0].id));

  assert.deepEqual(problems, [], "every round must overlap uploads and settle to zero rows, zero files and no auth user, with one cleanup call");
});

test("HERO-3: the moderator can find and finish hides across the live queue", async () => {
  const owner = actors.photographer;
  const moderator = actors.moderator.client;
  const batchTime = "2026-11-21T10:00:00.123456Z";
  const olderTime = "2026-11-21T10:00:00.123455Z";
  const completedTime = "2026-11-22T10:00:00Z";
  const tied = Array.from({ length: 104 }, () => randomUUID()).sort().reverse();
  const oldest = randomUUID();
  const makeRow = (id: string, time: string, state: "pending" | "complete" | "deleting" | "no destination") => ({
    id,
    owner_id: owner.id,
    beach_id: BEACH,
    captured_on: DATE,
    kind: "photo",
    content_type: "image/jpeg",
    caption: `Synthetic queue ${id}`,
    status: "hidden",
    published_at: "2026-11-21T00:00:00Z",
    hidden_at: time,
    hidden_reason: "Synthetic retry test",
    storage_path: `${owner.id}/${id}${state === "complete" ? ".hidden" : ""}.jpg`,
    quarantine_path: state === "no destination" ? null : `${owner.id}/${id}.hidden.jpg`,
    deleting_at: state === "deleting" ? completedTime : null,
  });

  // Give one item on each page real bytes. Stop after the
  // hide RPC so the actual form has to move the bytes and finish the hide.
  const withBytes = new Set([tied[49], tied[99], oldest]);
  for (const id of withBytes) {
    const item = { id, ext: "jpg" };
    const { error: inserted } = await owner.client.from("media").insert({
      id, beach_id: BEACH, captured_on: DATE, kind: "photo", content_type: "image/jpeg", storage_path: path(item),
    });
    assert.equal(inserted, null, inserted?.message);
    const upload = await fixtureUpload(owner.id, path(item), photo.bytes, "image/jpeg");
    assert.equal(upload.error, null, upload.error?.message);
    await prepare(owner, id);
    const hide = await moderator.rpc("hide_media", { p_media_id: id, p_reason: "Synthetic retry test" });
    assert.equal(hide.data, "hidden", hide.error?.message);
    const updated = fixtureSql(
      "update public.media set hidden_at = :'time' where id = :'id' and owner_id = :'owner' returning id;",
      { id, owner: owner.id, time: id === oldest ? olderTime : batchTime },
    );
    assert.equal(updated, id);
  }

  const fixtureRows = [
    ...Array.from({ length: 205 }, () => makeRow(randomUUID(), completedTime, "complete")),
    ...tied.filter((id) => !withBytes.has(id)).map((id) => makeRow(id, batchTime, "pending")),
    makeRow(randomUUID(), completedTime, "deleting"),
    makeRow(randomUUID(), completedTime, "no destination"),
  ];
  const fields = `id, owner_id, beach_id, captured_on, kind, content_type, caption, status,
                  published_at, hidden_at, hidden_reason, storage_path, quarantine_path, deleting_at`;
  for (let offset = 0; offset < fixtureRows.length; offset += 50) {
    fixtureSql(`
      insert into public.media (${fields})
      select ${fields} from jsonb_populate_recordset(null::public.media, :'rows'::jsonb);
    `, { rows: JSON.stringify(fixtureRows.slice(offset, offset + 50)) });
  }

  // Build the same session cookie as the app so this can submit the rendered
  // form over HTTP with a moderator session and without browser dependencies.
  const cookie = await sessionCookie(moderator);
  const appFetch = createOriginFetch(appUrl);
  const moderatorFetch = (target: URL, options?: RequestInit) => appFetch(target, {
    ...options,
    headers: { cookie, origin: appUrl },
  });

  for (const path of ["/mod", `/media/${tied[49]}`]) {
    const pending = await moderatorFetch(new URL(`${path}?mod=revoke_pending`, appUrl));
    assert.equal(pending.status, 200);
    assert.match(await pending.text(), /Its files have not all moved to quarantine yet\./);
  }

  let page = new URL("/mod", appUrl);
  for (const [index, expected] of [tied.slice(0, 50), tied.slice(50, 100), [...tied.slice(100), oldest]].entries()) {
    const response = await moderatorFetch(page);
    assert.equal(response.status, 200);
    const html = await response.text();
    const retryForms = [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)]
      .filter(([, form]) => form.includes(">Finish file move</button>"));
    const ids = retryForms.map(([, form]) => form.match(/name="media_id" value="([^"]+)"/)?.[1]);
    assert.equal(ids.length, expected.length, `wrong number of retry forms on queue page ${index + 1}`);
    assert.deepEqual(ids, expected, `wrong rows or ordering on queue page ${index + 1}`);
    const older = html.match(/href="([^"]+)"[^>]*>Older unfinished hides<\/a>/)?.[1];
    assert.equal(Boolean(older), index < 2);

    const id = expected.at(-1)!;
    const guest = await appFetch(`/api/media/${id}`, { headers: { Range: "bytes=0-31" } });
    assert.equal(guest.status, 404, "BeachHero must hide the item before the file moves");
    assert.match(guest.headers.get("cache-control") ?? "", /no-store/);
    const form = retryForms[ids.indexOf(id)][1];
    const action = form.match(/name="(\$ACTION_ID_[^"]+)"/)?.[1];
    assert.ok(action, "the rendered form should provide a server action");
    const body = new FormData();
    body.set(action, "");
    body.set("media_id", id);
    const cursor = form.match(/name="before" value="([^"]+)"/)?.[1];
    if (cursor) body.set("before", cursor);
    const retry = await moderatorFetch(page, { method: "POST", body });
    assert.equal(retry.status, 303);
    const location = retry.headers.get("location");
    assert.ok(location, "retry redirect should include a Location header");
    const target = resolveOnOrigin(appUrl, location, page);
    assert.equal(target.searchParams.get("mod"), "revoked");
    assert.equal(target.searchParams.get("before"), page.searchParams.get("before"));
    const after = await (await moderatorFetch(target)).text();
    assert.match(after, /Files moved to quarantine\. A transfer that was already running may finish within 15 minutes\./);
    assert.ok(!after.includes(`name="media_id" value="${id}"`), "finished hide still has a retry form");
    const row = { data: storedPaths(id) };
    const destination = hiddenPath({ id, ext: "jpg" });
    assert.deepEqual(row.data, { storage_path: destination, quarantine_path: destination });
    const bytes = await moderator.storage.from("media").download(destination);
    assert.equal(bytes.error, null, bytes.error?.message);
    assert.deepEqual(Buffer.from(await bytes.data!.arrayBuffer()), photo.bytes);
    const review = await moderatorFetch(new URL(`/api/media/${id}`, appUrl));
    assert.equal(review.status, 200, "moderator still reviews quarantined bytes through BeachHero");
    assert.deepEqual(Buffer.from(await review.arrayBuffer()), photo.bytes);
    const original = await admin.storage.from("media").list(owner.id, { search: `${id}.jpg` });
    assert.equal(original.error, null, original.error?.message);
    assert.deepEqual(original.data, [], "the original object is gone from Storage");
    if (older) page = resolveOnOrigin(appUrl, older, page);
  }

  const beyondEnd = new URL("/mod", appUrl);
  beyondEnd.searchParams.set("before", `${olderTime}|${oldest}`);
  const empty = await (await moderatorFetch(beyondEnd)).text();
  assert.match(empty, />No older unfinished hides\.<\/p>/);
  assert.match(empty, />Newest unfinished hides<\/a>/);
});

function tally(xs: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[x] = (out[x] ?? 0) + 1;
  return out;
}

test("HERO-1: client allowance precedes shared budgets and rolls over independently",
  async (t) => {
    // A temporary copy of the table, which the application logins may not create: use the owner's login.
    const budget = new Pool({ connectionString: suite.stack.postgres.adminUrl, options: "-c search_path=pg_temp,better_auth", max: 1 });
    t.after(() => budget.end());
    await budget.query("create temporary table auth_budget (like better_auth.auth_budget including all)");
    const start = new Date("2030-01-01T00:00:00Z");
    const at = (minute: number) => new Date(start.getTime() + minute * 60_000);
    const take = (client: string, recipient: string, minute = 0) =>
      takeDatabaseAuthBudget(budget, "mail", recipient, client, at(minute), { clientDay: 1_000_000, day: 90 });
    const count = async (key: string) => (await budget.query<{ count: number }>(
      "select count from auth_budget where starts_with(bucket, $1)", [`mail:${key}:`],
    )).rows[0]?.count ?? 0;

    for (let n = 0; n < 24; n++) assert.ok(await take("a", `mailbox-${n}`));
    assert.equal(await take("a", "unused"), false);
    assert.equal(await count("client:a"), 24);
    assert.equal(await count("global-hour"), 24);
    assert.equal(await count("unused"), 0);
    for (let n = 0; n < 6; n++) assert.ok(await take("b", "same-mailbox"));
    assert.equal(await take("b", "same-mailbox"), false);
    assert.equal(await count("client:b"), 7);
    assert.equal(await count("global-hour"), 30);
    for (let n = 0; n < 10; n++) assert.ok(await take("b", `other-${n}`));
    assert.equal(await take("c", "unused"), false);
    assert.equal(await count("client:c"), 1);
    assert.equal(await count("global-day"), 40);
    assert.equal(await count("unused"), 0);

    assert.equal(await take("a", "mailbox-0", 15), false);
    assert.equal(await count("client:a"), 1);
    assert.equal(await count("global-hour"), 40);
    for (let n = 0; n < 24; n++) assert.ok(await take("a", `new-${n}`, 60));
    for (let n = 0; n < 16; n++) assert.ok(await take("b", `new-${n}`, 60));
    for (let n = 0; n < 10; n++) assert.ok(await take("b", `last-${n}`, 120));
    assert.equal(await count("global-day"), 90);
    assert.equal(await take("c", "unused", 120), false);
    assert.equal(await count("global-hour"), 10);
    assert.ok(await take("a", "mailbox-0", 1_440));
    assert.equal(await count("global-day"), 1);
    assert.equal(await count("global-hour"), 1);
    assert.equal(await count("client:a"), 1);

    for (let n = 0; n < 30; n++) {
      assert.ok(await takeDatabaseAuthBudget(budget, "password", `pw-${n}`, "a", at(1_440)));
    }
    assert.equal(await takeDatabaseAuthBudget(budget, "password", "unused", "a", at(1_440)), false);
    assert.ok(await takeDatabaseAuthBudget(budget, "password", "unused", "b", at(1_440)));
    assert.ok(await takeDatabaseAuthBudget(budget, "password", "unused", "a", at(1_455)));
  });

test("HERO-2: restricted captures cannot be downloaded as attachments", async (t) => {
  const appFetch = createOriginFetch(appUrl);
  const owner = actors.photographer.client;
  const moderator = actors.moderator.client;
  const ownerHeaders = { cookie: await sessionCookie(owner) };
  const moderatorHeaders = { cookie: await sessionCookie(moderator) };

  async function uploadDraft() {
    const id = randomUUID();
    const storagePath = path({ id, ext: photo.ext });
    assert.ifError((await owner.from("media").insert({
      id, beach_id: BEACH, captured_on: DATE, kind: "photo", content_type: photo.type, storage_path: storagePath,
    })).error);
    assert.ifError((await fixtureUpload(actors.photographer.id, storagePath, photo.bytes, photo.type)).error);
    return id;
  }

  async function publish(id: string) {
    await prepare(actors.photographer, id);
  }

  // A draft is read from its stored file; a published capture is always its public rendition.
  async function assertInlinePhoto(id: string, headers: HeadersInit, expected: Buffer = photo.bytes) {
    const response = await appFetch(`/api/media/${id}`, { headers });
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
  }

  async function assertDownloadDenied(id: string, headers: HeadersInit) {
    const response = await appFetch(`/api/media/${id}?download=1`, { headers });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("content-disposition"), null);
    assert.equal(await response.text(), "Not found");
  }

  await t.test("the owner can see a draft inline but cannot download it", async () => {
    const id = await uploadDraft();
    await assertInlinePhoto(id, ownerHeaders);
    await assertDownloadDenied(id, ownerHeaders);
  });

  await t.test("a moderator can review a hidden capture inline but cannot download it", async () => {
    const id = await uploadDraft();
    await publish(id);
    assert.deepEqual(await hideMediaFlow(flowsOf(moderator), id, "Synthetic attachment denial"), { ok: true, result: "hidden" });
    await assertInlinePhoto(id, moderatorHeaders);
    await assertDownloadDenied(id, moderatorHeaders);
  });

  await t.test("starting deletion revokes the attachment while the published row still exists", async () => {
    const id = await uploadDraft();
    await publish(id);
    await assertInlinePhoto(id, ownerHeaders, prepared(id).bytes);
    const begun = await owner.rpc("begin_media_deletion", { p_media_id: id });
    assert.ifError(begun.error);
    assert.equal(begun.data, path({ id, ext: photo.ext }));
    const row = await owner.from("media").select("status, deleting_at").eq("id", id).single();
    assert.ifError(row.error);
    assert.equal(row.data.status, "published");
    assert.ok(row.data.deleting_at);

    await assertDownloadDenied(id, ownerHeaders);
  });
});

test("HERO-6: concurrent desired-state retries remain one Shaka and cleanup revokes it", async () => {
  const owner = actors.photographer;
  const reactor = await makeUser("shaka-reactor");
  const other = actors.other;
  const id = randomUUID();
  const storagePath = `${owner.id}/${id}.jpg`;
  assert.ifError((await owner.client.from("media").insert({
    id, beach_id: "tamarindo", captured_on: DATE, kind: "photo",
    content_type: "image/jpeg", storage_path: storagePath,
  })).error);
  assert.ifError((await fixtureUpload(owner.id, storagePath, photo.bytes, "image/jpeg")).error);
  await prepare(owner, id);

  async function set(actor: Actor, active: boolean, count: number) {
    const result = await actor.client.rpc("set_capture_shaka", { p_media_id: id, p_active: active });
    assert.ifError(result.error);
    assert.deepEqual(result.data, [{ shaka_count: count, viewer_has_shaka: active }]);
  }
  await Promise.all(Array.from({ length: 4 }, () => set(reactor, true, 1)));
  await set(other, true, 2);
  assert.ok((await anon.rpc("set_capture_shaka", { p_media_id: id, p_active: false })).error, "a guest cannot react");
  assert.deepEqual((await anon.rpc("capture_shakas", { p_media_id: id })).data, [
    { shaka_count: 2, viewer_has_shaka: false },
  ]);
  await Promise.all(Array.from({ length: 4 }, () => set(reactor, false, 1)));
  await set(reactor, true, 2);
  await deleteAccountAndMedia(suite.stack.operator, suite.stack.store, reactor.id);
  delete actors["shaka-reactor"];
  const stale = await reactor.client.rpc("set_capture_shaka", { p_media_id: id, p_active: true });
  assert.ok(stale.error);
  assert.deepEqual((await anon.rpc("capture_shakas", { p_media_id: id })).data, [
    { shaka_count: 1, viewer_has_shaka: false },
  ]);
  const begin = await owner.client.rpc("begin_media_deletion", { p_media_id: id });
  assert.ifError(begin.error);
  assert.deepEqual((await anon.rpc("capture_shakas", { p_media_id: id })).data, []);
  assert.deepEqual((await other.client.rpc("set_capture_shaka", { p_media_id: id, p_active: false })).data, []);
});

test("HERO-9: homepage clip requests retain public visibility for guests, owners, and moderators", async () => {
  const owner = actors.photographer;
  const moderator = actors.moderator;
  const fetchApp = createOriginFetch(appUrl);
  const [ownerCookie, moderatorCookie] = await Promise.all([sessionCookie(owner.client), sessionCookie(moderator.client)]);

  async function draft() {
    const id = randomUUID();
    const storagePath = `${owner.id}/${id}.mp4`;
    assert.ifError((await owner.client.from("media").insert({ id, beach_id: "dominical", captured_on: DATE,
      kind: "clip", content_type: "video/mp4", storage_path: storagePath })).error);
    assert.ifError((await fixtureUpload(owner.id, storagePath, clip.bytes, "video/mp4")).error);
    return id;
  }
  const url = (id: string) => `/api/landing-clip/${id}`;
  async function denied(id: string) {
    for (const cookie of [null, ownerCookie, moderatorCookie]) {
      for (const range of [null, "bytes=0-63"]) {
        const response = await fetchApp(url(id), { headers: {
          ...(cookie ? { cookie } : {}), ...(range ? { Range: range } : {}),
        } });
        assert.equal(response.status, 404);
        assert.match(response.headers.get("cache-control") ?? "", /no-store/);
        assert.equal((await response.arrayBuffer()).byteLength, 0);
      }
    }
  }

  const hidden = await draft();
  const deleting = await draft();
  await denied(hidden);
  for (const id of [hidden, deleting]) {
    await prepare(owner, id);
    const result = await fetchApp(url(id), { headers: { Range: "bytes=0-63" } });
    assert.equal(result.status, 206);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), prepared(id).bytes.subarray(0, 64));
  }
  assert.ifError((await moderator.client.rpc("hide_media", { p_media_id: hidden, p_reason: "Synthetic weekly clip test" })).error);
  assert.ifError((await owner.client.rpc("begin_media_deletion", { p_media_id: deleting })).error);
  await denied(hidden);
  await denied(deleting);
});

test("HERO-1: sign-in email limits: per address a day, per mailbox, and a site ceiling that a few addresses cannot use up", async (t) => {
  const budget = new Pool({ connectionString: suite.stack.postgres.adminUrl, options: "-c search_path=pg_temp,better_auth", max: 1 });
  t.after(() => budget.end());
  const fresh = () => budget.query("truncate auth_budget");
  await budget.query("create temporary table auth_budget (like better_auth.auth_budget including all)");
  const start = new Date("2031-01-01T00:00:00Z");
  const at = (minute: number) => new Date(start.getTime() + minute * 60_000);
  const mail = (client: string, recipient: string, minute: number, override?: { day?: number }) =>
    takeDatabaseAuthBudget(budget, "mail", recipient, client, at(minute), override);

  // One client address (a shared mobile-carrier address, say) may make 30 sign-in emails a day.
  for (let n = 0; n < 30; n++) assert.ok(await mail("same-address", `person-${n}`, n * 40), `email ${n + 1} is allowed`);
  assert.equal(await mail("same-address", "person-31", 1_250), false, "the 31st is refused");
  assert.ok(await mail("another-address", "person-31", 1_250), "another address is unaffected");
  assert.ok(await mail("same-address", "person-31", 1_440), "the allowance returns the next day");

  // The decision: eight addresses at their full allowance (240 emails) leave the site open to everyone.
  await fresh();
  for (let attacker = 0; attacker < 8; attacker++) {
    for (let n = 0; n < 30; n++) assert.ok(await mail(`attacker-${attacker}`, `target-${attacker}-${n}`, n * 45 + attacker), "an attacker's own allowance");
  }
  assert.ok(await mail("honest-client", "honest@example.test", 1_400), "a new, honest client can still sign in");

  // One mailbox cannot be bombed: 6 per 15 minutes, 12 per day, whoever asks.
  await fresh();
  for (let n = 0; n < 12; n++) assert.ok(await mail(`asker-${n}`, "victim", n * 60), `mail ${n + 1} to one mailbox`);
  assert.equal(await mail("asker-13", "victim", 13 * 60), false, "the 13th mail to one mailbox in a day is refused");
  assert.ok(await mail("asker-13", "someone-else", 13 * 60), "other mailboxes are unaffected");

  // The site ceiling is real: 1000 emails a day by default, and it follows BEACHHERO_AUTH_GLOBAL_DAY_LIMIT.
  await fresh();
  let allowed = 0;
  for (let client = 0; client < 40; client++) {
    for (let n = 0; n < 30; n++) if (await mail(`fleet-${client}`, `box-${client}-${n}`, n * 45 + (client % 40))) allowed++;
  }
  assert.equal(allowed, 1_000, "the day ceiling stops the 1001st email");
  await fresh();
  const before = process.env.BEACHHERO_AUTH_GLOBAL_DAY_LIMIT;
  process.env.BEACHHERO_AUTH_GLOBAL_DAY_LIMIT = "100";
  t.after(() => { if (before === undefined) delete process.env.BEACHHERO_AUTH_GLOBAL_DAY_LIMIT; else process.env.BEACHHERO_AUTH_GLOBAL_DAY_LIMIT = before; });
  allowed = 0;
  for (let client = 0; client < 6; client++) {
    for (let n = 0; n < 25; n++) if (await mail(`small-${client}`, `box-${client}-${n}`, n * 50 + client)) allowed++;
  }
  assert.equal(allowed, 100, "the operator's ceiling applies");
});
