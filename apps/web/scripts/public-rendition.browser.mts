import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { clipFixture, padMp4Fixture } from "./lib/clip-duration-media.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { putAndRegister } from "../src/lib/db/objects.ts";
import { MAX_CLIP_BYTES, MAX_PHOTO_BYTES } from "../src/lib/media/rules.ts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

test("real browser and Storage enforce the decimal clip limit and prepare a private-original publication",
  { timeout: 150_000 }, async (t) => {
    const app = localUrl("APP_URL");
    const sql = fx.sql;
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
      if (id) await fx.cleanup(id);
    });
    const browser = await launchTestBrowser(t);
    const page = await newMobilePage(browser, { width: 390, height: 844 });
    await page.goto(`${app}/login?next=/upload`);
    const signIn = page.getByRole("form", { name: "Sign in with an email link" });
    await signIn.getByLabel("Email", { exact: true }).fill(email);
    await signIn.getByRole("button", { name: "Send sign-in link" }).tap();
    await signIn.getByRole("status").filter({ hasText: "Check your email" }).waitFor();
    const message = await fx.inbox.waitFor(email);
    const link = message.text.match(/https?:\/\/\S+\/auth\/callback\?\S+/)?.[0];
    const callback = link ? new URL(link) : undefined;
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
    // The cap is enforced where a file is registered: a photo over its limit is refused and leaves no bytes.
    const owner = await fx.account("limit");
    const id = randomUUID(), photo = `${owner.id}/${id}.jpg`;
    const made = await fx.as(owner).query(
      `insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
       values ($1, 'pavones', '2025-12-04', 'photo', 'image/jpeg', $2)`, [id, photo]);
    assert.equal(made.error, null, made.error?.message);
    const tooBig = await putAndRegister({
      store: fx.store, db: fx.stack.db.account(owner.id, { upload_path: photo }), kind: "original", path: photo, owner: owner.id,
      contentType: "image/jpeg", body: new Blob([new Uint8Array(MAX_PHOTO_BYTES + 1)]).stream(), maxBytes: MAX_CLIP_BYTES,
    });
    assert.ok(!tooBig.ok && tooBig.reason === "refused", "Registering a photo over its current cap was accepted");
    assert.equal(sql("select count(*) from storage.objects where bucket_id = 'media' and name = :'photo';", { photo }), "0");
    assert.deepEqual(await fx.stack.store.stat("original", id), null);
    // A trusted import can put an oversized original into the registry.
    // Publication must still use its actual stored size and refuse that draft.
    const oversize = randomUUID();
    const oversizeFile = await fx.store.put("original", oversize, new Blob([new Uint8Array(MAX_PHOTO_BYTES + 1)]).stream(), { maxBytes: MAX_CLIP_BYTES });
    await fx.operator.query(
      `insert into storage.objects (id, bucket_id, name, owner, owner_id, metadata)
       values ($1::uuid, 'media', $2, $3::uuid, $3::text, $4::jsonb)`,
      [oversize, photo, owner.id, JSON.stringify({ size: MAX_PHOTO_BYTES + 1, mimetype: "image/jpeg", eTag: oversizeFile.etag })]);
    assert.equal((await fx.as(owner).rpc("publish_media", { p_media_id: id })).error?.code, "BH002");
    assert.equal(sql("select status from public.media where id = :'id';", { id }), "draft");
    // Neither original nor public copy is reachable by anyone but the owner or the published view.
    const asGuest = (path: string) => fetch(`${app}${path}`);
    assert.equal((await asGuest(`/api/media/${id}`)).status, 404);
    assert.equal((await asGuest(`/api/media/${info.id}`)).status, 200);
    assert.notDeepEqual(Buffer.from(await (await asGuest(`/api/media/${info.id}`)).arrayBuffer()).length, info.originalSize,
      "a guest receives the public copy, never the original");

    const legacy = randomUUID();
    const ownerId = accountId();
    const original = `${ownerId}/${legacy}.jpg`;
    const originalBytes = await readFile(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
    sql(`insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, caption)
       values (:'legacy', :'owner', 'pavones', '2025-12-04', 'photo', 'image/jpeg', :'original', 'Legacy test photo');`,
      { legacy, owner: ownerId, original });
    const legacyId = randomUUID();
    const legacyFile = await fx.store.put("original", legacyId, new Blob([originalBytes]).stream(), { maxBytes: MAX_PHOTO_BYTES });
    await fx.operator.query(
      `insert into storage.objects (id, bucket_id, name, owner, owner_id, metadata)
       values ($1::uuid, 'media', $2, $3::uuid, $3::text, $4::jsonb)`,
      [legacyId, original, ownerId, JSON.stringify({ size: originalBytes.length, mimetype: "image/jpeg", eTag: legacyFile.etag })]);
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
