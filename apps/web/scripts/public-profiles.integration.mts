import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { MAX_AVATAR_INPUT_BYTES } from "../src/lib/profile/rules.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { createBetterAuthSessionFixture } from "./lib/better-auth-session-fixture.mts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";
import { fixtureDatabaseUrl, loopbackOrigin, pinnedFetch } from "./lib/integration-url-policy.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";

test("HERO-8: competing claims and private, replaceable avatar bytes follow canonical deletion", {
  skip: !process.env.APP_URL && "Requires the disposable app preview", timeout: 90_000,
}, async (t) => {
  const app = loopbackOrigin(process.env.APP_URL ?? "", "APP_URL");
  const api = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
  const database = process.env.SUPABASE_DB_URL ?? "";
  assert.notEqual(fixtureDatabaseUrl(database).port, "54322", "Use a disposable preview stack");
  const fixtureSql = createFixtureSql(database);
  const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(publishable && service);
  const opts = {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(api) },
  };
  const admin = createClient(api, service, opts);
  const guest = createClient(api, publishable, opts);
  const sessions = await createBetterAuthSessionFixture(app, fixtureSql);
  const ids = new Set<string>();
  t.after(async () => {
    try {
      await sessions.close();
    } finally {
      for (const id of ids) await deleteAccountAndMedia(admin, id);
    }
  });

  async function actor() {
    const email = `hero8-lifecycle-${randomUUID()}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    assert.ifError(error);
    assert.ok(data.user);
    const id = data.user.id;
    ids.add(id);
    const client = createClient(api, publishable!, opts);
    await signInFixtureByEmail(admin, client, email);
    return { id, email, client };
  }

  const first = await actor();
  const second = await actor();
  const handle = `surf_${randomUUID().slice(0, 12).replaceAll("-", "")}`;
  const save = (client: typeof guest, name: string, bio: string | null = null) =>
    client.rpc("save_public_profile", { p_username: name, p_bio: bio });
  const results = await Promise.all([save(first.client, handle.toUpperCase()), save(second.client, handle)]);
  assert.ok(results.every(({ error }) => !error));
  assert.deepEqual(results.map(({ data }) => data).sort(), ["saved", "taken"]);
  const winner = results[0].data === "saved" ? first : second;
  const other = winner === first ? second : first;
  assert.deepEqual((await other.client.rpc("own_public_profile").single()).data, {
    username: null, bio: null, avatar_version: null,
  });
  assert.ok((await save(guest, "anonymous")).error);
  const direct = await other.client.from("profiles").update({ username: "staff_name" }).eq("id", winner.id);
  assert.ok(direct.error);
  assert.equal((await other.client.from("profiles").select("username").eq("id", winner.id)).data?.length, 0);
  assert.ok((await guest.from("profiles").select("username")).error);

  const cookie = await sessions.cookie(winner.id, winner.email);
  const http = pinnedFetch(app);
  const avatar = app + "/api/profile/avatar";
  const patch = (origin: string, session?: string) =>
    http(app + "/api/profile", { method: "PATCH", headers: {
      Origin: origin, "Content-Type": "application/json", ...session ? { Cookie: session } : {},
    }, body: JSON.stringify({ username: handle, bio: "Synthetic profile", account_id: other.id }) });
  assert.equal((await patch(app)).status, 401);
  assert.equal((await patch("https://example.invalid", cookie)).status, 403);
  assert.equal((await patch(app, cookie)).status, 200);
  assert.equal((await winner.client.rpc("own_public_profile").single()).data?.bio, "Synthetic profile");
  assert.equal((await other.client.rpc("own_public_profile").single()).data?.username, null);
  const photo = await sharp({ create: { width: 32, height: 28, channels: 3, background: "teal" } })
    .withExif({ IFD0: { Artist: "synthetic-source" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "9/1 30/1 0/1" } })
    .jpeg().toBuffer();
  const sourceMetadata = await sharp(photo).metadata();
  assert.ok(sourceMetadata.exif, "Source fixture has EXIF");
  assert.ok(sourceMetadata.exif.includes(Buffer.from("synthetic-source")));
  // GPS latitude/ref tags occur in the synthetic GPS directory.
  assert.ok(sourceMetadata.exif.includes(Buffer.from([0x01, 0x00, 0x02, 0x00])) ||
    sourceMetadata.exif.includes(Buffer.from([0x00, 0x01, 0x00, 0x02])), "Source fixture has GPS EXIF");
  const put = (body: Buffer, type: string, origin = app, session?: string) =>
    http(avatar, { method: "PUT", headers: {
      Origin: origin, "Content-Type": type, ...session ? { Cookie: session } : {},
    }, body });

  assert.equal((await put(photo, "image/jpeg")).status, 401);
  assert.equal((await put(photo, "image/jpeg", "https://example.invalid", cookie)).status, 403);
  assert.equal((await put(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml", app, cookie)).status, 415);
  assert.equal((await put(photo, "image/png", app, cookie)).status, 422);
  assert.equal((await put(photo.subarray(0, 25), "image/jpeg", app, cookie)).status, 422);
  assert.equal((await put(Buffer.alloc(MAX_AVATAR_INPUT_BYTES + 1), "image/jpeg", app, cookie)).status, 413);
  const largePixels = await sharp({ create: { width: 5000, height: 5000, channels: 3, background: "white" } }).png().toBuffer();
  assert.ok(largePixels.byteLength < MAX_AVATAR_INPUT_BYTES);
  assert.equal((await put(largePixels, "image/png", app, cookie)).status, 422);

  async function upload(body: Buffer, type: string) {
    const response = await put(body, type, app, cookie);
    assert.equal(response.status, 200);
    const { version } = await response.json() as { version: string };
    return `${avatar}/${handle}?v=${version}`;
  }
  const firstURL = await upload(photo, "image/jpeg");
  const photoResponse = await http(firstURL);
  assert.equal(photoResponse.status, 200);
  assert.equal(photoResponse.headers.get("content-type"), "image/webp");
  assert.equal(photoResponse.headers.get("x-content-type-options"), "nosniff");
  assert.equal(photoResponse.headers.get("cache-control"), "private, no-store");
  const rendered = Buffer.from(await photoResponse.arrayBuffer());
  const metadata = await sharp(rendered).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.exif, metadata.xmp], [512, 512, undefined, undefined]);
  assert.ok(rendered.byteLength <= 100_000);

  const publicResult = await guest.rpc("public_profile", { p_username: handle }).single();
  assert.ifError(publicResult.error);
  assert.deepEqual(Object.keys(publicResult.data).sort(), ["avatar_version", "bio", "captures", "username"]);
  const page = await http(`${app}/u/${handle}`);
  assert.equal(page.status, 200);
  const payload = await page.text();
  assert.ok(payload.includes(handle));
  assert.ok(!payload.includes(winner.id) && !payload.includes(winner.email),
    "The public document included private identity data");

  const secondURL = await upload(await sharp({ create: { width: 40, height: 20, channels: 4, background: "gold" } }).png().toBuffer(), "image/png");
  assert.notEqual(firstURL, secondURL);
  assert.equal((await http(firstURL)).status, 404);
  assert.equal((await put(Buffer.from("broken"), "image/webp", app, cookie)).status, 422);
  assert.equal((await http(secondURL)).status, 200, "A failed replacement preserves the photo");
  const remove = () => http(avatar, { method: "DELETE", headers: { Origin: app, Cookie: cookie } });
  assert.equal((await remove()).status, 204);
  assert.equal((await remove()).status, 204);
  assert.equal((await http(secondURL)).status, 404);

  const lastURL = await upload(photo, "image/jpeg");
  assert.ifError((await admin.rpc("begin_account_deletion", { p_user_id: winner.id })).error);
  assert.equal((await http(lastURL)).status, 404);
  assert.equal((await http(`${app}/u/${handle}`)).status, 404);
  assert.equal((await put(photo, "image/jpeg", app, cookie)).status, 401);
  assert.equal((await save(winner.client, "late_change")).data, "inactive");
  const deleted = await deleteAccountAndMedia(admin, winner.id);
  assert.equal(deleted.userDeleted, true);
  assert.equal((await deleteAccountAndMedia(admin, winner.id)).userDeleted, false);
  assert.equal(fixtureSql("select count(*) from beachhero_private.profile_avatars where account_id = :'id';", { id: winner.id }), "0");
  assert.equal(fixtureSql("select count(*) from public.profiles where id = :'id';", { id: winner.id }), "0");
  assert.equal((await save(other.client, handle)).data, "saved", "Canonical deletion releases the username");
  ids.delete(winner.id);
});
