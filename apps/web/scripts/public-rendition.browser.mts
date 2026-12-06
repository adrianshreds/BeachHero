import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { clipFixture, padMp4Fixture } from "./lib/clip-duration-media.mts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { fixtureUpload } from "./lib/published-rendition-fixture.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";
import { fixtureDatabaseUrl, pinnedFetch } from "./lib/integration-url-policy.mts";
import { MAX_CLIP_BYTES, MAX_PHOTO_BYTES } from "../src/lib/media/rules.ts";

test("real browser and Storage enforce the decimal clip limit and prepare a private-original publication",
  { timeout: 150_000 }, async (t) => {
    const app = localUrl("APP_URL");
    const inbox = localUrl("MAILPIT_URL");
    const storage = localUrl("NEXT_PUBLIC_SUPABASE_URL");
    const database = fixtureDatabaseUrl(process.env.SUPABASE_DB_URL ?? "");
    assert.notEqual(database.port, "54322");
    const sql = createFixtureSql(database.href);
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    assert.ok(serviceKey);
    const admin = createClient(storage, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(storage) },
    });
    const directory = await mkdtemp(join(tmpdir(), "beachhero-real-upload-boundary-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const exact = clipFixture(directory, { name: "exact-150mb", ext: "mp4", seconds: 20, audioSeconds: 20,
      audio: { rate: 48_000, channels: 2, tone: true } });
    const over = join(directory, "one-byte-over.mp4");
    await copyFile(exact, over);
    await padMp4Fixture(exact, MAX_CLIP_BYTES);
    await padMp4Fixture(over, MAX_CLIP_BYTES + 1);

    const email = `hero1-rendition-${randomUUID()}@example.test`;
    const accountId = () => sql(`select i.account_id from beachhero_private.better_auth_identities i
      join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
    t.after(async () => {
      const id = accountId();
      if (id) await deleteAccountAndMedia(admin, id);
    });
    const browser = await launchTestBrowser(t);
    const page = await newMobilePage(browser, { width: 390, height: 844 });
    await page.goto(`${app}/login?next=/upload`);
    const signIn = page.getByRole("form", { name: "Sign in with an email link" });
    await signIn.getByLabel("Email", { exact: true }).fill(email);
    await signIn.getByRole("button", { name: "Send sign-in link" }).tap();
    await signIn.getByRole("status").filter({ hasText: "Check your email" }).waitFor();
    let callback: URL | undefined;
    const inboxFetch = pinnedFetch(inbox);
    for (let attempt = 0; !callback && attempt < 40; attempt++) {
      const search = new URL("/api/v1/search", inbox);
      search.searchParams.set("query", `to:${email}`);
      const list = await (await inboxFetch(search)).json();
      if (list.messages[0]) {
        const detail = await (await inboxFetch(`${inbox}/api/v1/message/${list.messages[0].ID}`)).json();
        const link = detail.Text.match(/https?:\/\/\S+\/auth\/callback\?\S+/)?.[0];
        if (link) callback = new URL(link);
      }
      if (!callback) await delay(250);
    }
    assert.ok(callback && callback.origin === app, "Expected local synthetic sign-in link");
    await page.goto(callback.href);
    await page.waitForURL(`${app}/upload`);
    await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption("pavones");
    await page.getByLabel("Date you shot it").fill("2025-12-04");
    const file = page.getByLabel("Photo or short clip");
    await file.setInputFiles(over);
    await page.getByRole("button", { name: "Upload and publish" }).tap();
    await page.getByText("Clips must be 150 MB or smaller.", { exact: true }).waitFor();
    assert.equal(sql("select count(*) from public.media where owner_id = :'owner';", { owner: accountId() }), "0");

    const oversizeStatus = await page.evaluate(async ({ id, size }) => {
      const body = new Blob([new Uint8Array(size)], { type: "video/mp4" });
      return (await fetch(`/api/upload/${id}`, { method: "PUT", body })).status;
    }, { id: randomUUID(), size: MAX_CLIP_BYTES + 1 });
    assert.equal(oversizeStatus, 413, "the server rejects over-limit clips before reading Storage");

    await file.setInputFiles(exact);
    const uploaded = page.waitForResponse((response) => response.request().method() === "PUT" &&
      new URL(response.url()).pathname.startsWith("/api/upload/"), { timeout: 60_000 });
    await page.getByRole("button", { name: "Upload and publish" }).tap();
    assert.equal((await uploaded).status(), 204);
    await page.getByRole("link", { name: "View it" }).waitFor({ timeout: 90_000 });
    const info = JSON.parse(sql(`
      select jsonb_build_object('id', m.id, 'owner', m.owner_id, 'original', m.storage_path, 'originalSize', m.byte_size,
        'publicPath', r.storage_path, 'publicSize', r.byte_size, 'revision', r.revision)
      from public.media m join beachhero_private.media_renditions r on r.media_id = m.id
      where m.owner_id = :'owner';`, { owner: accountId() }));
    assert.equal(info.originalSize, MAX_CLIP_BYTES);
    assert.ok(info.publicSize > 0 && info.publicSize < MAX_CLIP_BYTES);
    assert.notEqual(info.original, info.publicPath);
    assert.ok(info.revision);
    assert.equal(sql("select file_size_limit from storage.buckets where id='media';", {}), String(MAX_CLIP_BYTES));
    assert.equal(sql("select storage_path from public.published_media_rendition(:'id');", { id: info.id }), info.publicPath);
    const other = await admin.auth.admin.createUser({ email: `hero1-limit-${randomUUID()}@example.test`, email_confirm: true });
    assert.ifError(other.error);
    assert.ok(other.data.user);
    const owner = other.data.user;
    t.after(() => deleteAccountAndMedia(admin, owner.id));
    const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    assert.ok(publicKey);
    const client = createClient(storage, publicKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(storage) } });
    const generated = await admin.auth.admin.generateLink({ type: "magiclink", email: owner.email! });
    assert.ifError(generated.error);
    assert.ifError((await client.auth.verifyOtp({ type: "magiclink", token_hash: generated.data.properties!.hashed_token })).error);
    const id = randomUUID(), photo = `${owner.id}/${id}.jpg`;
    assert.ifError((await client.from("media").insert({
      id, beach_id: "pavones", captured_on: "2025-12-04", kind: "photo", content_type: "image/jpeg", storage_path: photo,
    })).error);
    const tooBig = await fixtureUpload(owner.id, photo, Buffer.alloc(MAX_PHOTO_BYTES + 1), "image/jpeg");
    assert.ok(tooBig.error, "Direct Storage upload accepted a photo over its current cap");
    assert.equal(sql("select count(*) from storage.objects where bucket_id = 'media' and name = :'photo';", { photo }), "0");
    // A trusted import can put an oversized original into the raised bucket.
    // Publication must still use its actual stored size and refuse that draft.
    assert.ifError((await admin.storage.from("media").upload(photo, Buffer.alloc(MAX_PHOTO_BYTES + 1),
      { contentType: "image/jpeg" })).error);
    assert.equal((await client.rpc("publish_media", { p_media_id: id })).error?.code, "BH002");
    assert.equal(sql("select status from public.media where id = :'id';", { id }), "draft");
    assert.notEqual((await client.storage.from("media").download(info.original)).error, null);
    assert.notEqual((await client.storage.from("media").download(info.publicPath)).error, null);

    const legacy = randomUUID();
    const ownerId = accountId();
    const original = `${ownerId}/${legacy}.jpg`;
    const originalBytes = await readFile(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
    sql(`insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, caption)
       values (:'legacy', :'owner', 'pavones', '2025-12-04', 'photo', 'image/jpeg', :'original', 'Legacy test photo');`,
      { legacy, owner: ownerId, original });
    assert.ifError((await fixtureUpload(ownerId, original, originalBytes, "image/jpeg")).error);
    const publishedAt = "2025-12-04 12:00:00+00";
    sql("update public.media set status='published', published_at = :'publishedAt' where id = :'legacy';", { legacy, publishedAt });
    assert.equal(sql("select count(*) from public.published_media_rendition(:'legacy');", { legacy }), "0");
    const unavailable = await fetch(`${app}/api/media/${legacy}`);
    // Before read-side cutover the legacy object is missing. Read-side
    // delivery reports an explicit preparing state and still returns no media.
    if (unavailable.status === 503) {
      assert.equal(unavailable.headers.get("x-media-state"), "preparing");
    } else {
      assert.equal(unavailable.status, 404);
    }
    assert.doesNotMatch(unavailable.headers.get("content-type") ?? "", /^image\//);
    await page.goto(`${app}/me`);
    await page.getByRole("button", { name: "Prepare public copy" }).tap();
    await page.waitForURL(`${app}/media/${legacy}`, { timeout: 20_000 });
    const legacyCopy = sql("select storage_path from public.published_media_rendition(:'legacy');", { legacy });
    assert.ok(legacyCopy);
    if (unavailable.status === 503) {
      const downloadedClip = await page.request.get(`${app}/api/media/${info.id}?download=1`);
      assert.equal(downloadedClip.status(), 200);
      assert.equal(downloadedClip.headers()["content-disposition"], `attachment; filename="beachhero-${info.id}.mp4"`);
      assert.equal((await downloadedClip.body()).length, info.publicSize);
      const downloadedPhoto = await page.request.get(`${app}/api/media/${legacy}?download=1`);
      assert.equal(downloadedPhoto.status(), 200);
      assert.equal(downloadedPhoto.headers()["content-type"], "image/webp");
      assert.equal(downloadedPhoto.headers()["content-disposition"], `attachment; filename="beachhero-${legacy}.webp"`);
      assert.notDeepEqual(await downloadedPhoto.body(), originalBytes);
    }
    assert.equal(sql("select published_at from public.media where id = :'legacy';", { legacy }), publishedAt);
    await page.getByRole("button", { name: "Delete permanently" }).tap();
    await page.waitForURL(`${app}/me?deleted=1`);
    assert.equal(sql("select count(*) from storage.objects where bucket_id='media' and name in (:'original', :'copy');",
      { original, copy: legacyCopy }), "0");
  });
