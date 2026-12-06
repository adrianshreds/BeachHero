import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import sharp from "sharp";
import { instagramProfileUrl, parseInstagramHandle } from "../src/lib/profile/instagram.ts";
import { MAX_AVATAR_INPUT_BYTES } from "../src/lib/profile/rules.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { createBetterAuthSessionFixture } from "./lib/better-auth-session-fixture.mts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";
import { fixtureDatabaseUrl, loopbackOrigin, pinnedFetch } from "./lib/integration-url-policy.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";
import { ownerReadFault } from "./lib/owner-read-fault.mts";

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
    username: null, bio: null, avatar_version: null, hidden: false, instagram: null,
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


  async function upload(body: Buffer, type: string) {
    const response = await put(body, type, app, cookie);
    assert.equal(response.status, 200);
    const { version } = await response.json() as { version: string };
    return `${avatar}/${handle}?v=${version}`;
  }
  const cameraJpeg = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: "teal" } }).jpeg().toBuffer();
  for (const [width, height] of [[5712, 4284], [8064, 6048]]) {
    const jpeg = await cameraJpeg(width, height);
    assert.ok(jpeg.byteLength < MAX_AVATAR_INPUT_BYTES);
    const url = await upload(jpeg, "image/jpeg");
    const response = await http(url);
    assert.equal(response.status, 200);
    const webp = Buffer.from(await response.arrayBuffer());
    const output = await sharp(webp).metadata();
    assert.deepEqual([output.format, output.width, output.height], ["webp", 512, 512]);
    assert.ok(webp.byteLength <= 100_000);
  }
  const oversize = await cameraJpeg(9000, 7200);
  assert.ok(oversize.byteLength < MAX_AVATAR_INPUT_BYTES);
  const tooManyPixels = await put(oversize, "image/jpeg", app, cookie);
  assert.equal(tooManyPixels.status, 422);
  assert.deepEqual(await tooManyPixels.json(), { error: "profileAvatarResolution" });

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
  assert.deepEqual(Object.keys(publicResult.data).sort(), ["avatar_version", "bio", "captures", "instagram", "username"]);
  assert.equal(publicResult.data.instagram, null);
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
  const visibility = (method: string, origin = app, session?: string) =>
    http(app + "/api/profile/visibility", { method, headers: {
      Origin: origin, ...session ? { Cookie: session } : {},
    } });
  const profileUrl = `${app}/u/${handle}`;
  assert.equal((await visibility("DELETE")).status, 401);
  assert.equal((await visibility("DELETE", "https://example.invalid", cookie)).status, 403);
  assert.equal((await visibility("DELETE", app, await sessions.cookie(other.id, other.email))).status, 409);
  assert.equal((await http(profileUrl)).status, 200);
  assert.equal((await visibility("DELETE", app, cookie)).status, 204);
  assert.equal((await visibility("DELETE", app, cookie)).status, 204);
  assert.equal((await http(profileUrl)).status, 404);
  assert.equal((await http(secondURL)).status, 404);
  assert.equal((await winner.client.rpc("own_public_profile").single()).data?.hidden, true);
  assert.equal((await save(other.client, handle)).data, "taken");
  assert.equal((await visibility("PUT")).status, 401);
  assert.equal((await visibility("PUT", app, cookie)).status, 204);
  assert.equal((await visibility("PUT", app, cookie)).status, 204);
  assert.equal((await http(profileUrl)).status, 200);
  assert.equal((await http(secondURL)).status, 200);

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
  assert.equal((await visibility("PUT", app, cookie)).status, 401);
  const deleted = await deleteAccountAndMedia(admin, winner.id);
  assert.equal(deleted.userDeleted, true);
  assert.equal((await deleteAccountAndMedia(admin, winner.id)).userDeleted, false);
  assert.equal(fixtureSql("select count(*) from beachhero_private.profile_avatars where account_id = :'id';", { id: winner.id }), "0");
  assert.equal(fixtureSql("select count(*) from public.profiles where id = :'id';", { id: winner.id }), "0");
  assert.equal((await save(other.client, handle)).data, "saved", "Canonical deletion releases the username");
  ids.delete(winner.id);
});

test("HERO-8 follow-up: Instagram handle and username policy hold through the route, the RPC and the public page", {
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
  const opts = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(api) } };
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
  const http = pinnedFetch(app);

  const email = `hero8-policy-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user);
  const id = data.user.id;
  ids.add(id);
  const client = createClient(api, publishable!, opts);
  await signInFixtureByEmail(admin, client, email);
  const cookie = await sessions.cookie(id, email);

  // A username from before the policy, written straight into the table.
  const legacy = `fuck_${randomUUID().slice(0, 8).replaceAll("-", "")}`;
  fixtureSql("update public.profiles set username = :'name', bio = 'Before the policy' where id = :'id';", { id, name: legacy });

  const patch = (body: unknown, origin = app, session: string | null = cookie) =>
    http(app + "/api/profile", { method: "PATCH", headers: {
      Origin: origin, "Content-Type": "application/json", ...session ? { Cookie: session } : {},
    }, body: JSON.stringify(body) });
  const own = async () => (await client.rpc("own_public_profile").single()).data as
    { username: string | null; bio: string | null; instagram: string | null; hidden: boolean };
  const publicPage = async (name: string) => {
    const response = await http(`${app}/u/${name}`);
    return { status: response.status, html: await response.text() };
  };
  const link = (handle: string) => `href="https://www.instagram.com/${handle}/"`;

  // The legacy name saves again unchanged, so the settings form works for old accounts.
  let result = await patch({ username: legacy.toUpperCase(), bio: "Edited bio" });
  assert.equal(result.status, 200, "A legacy name must stay editable");
  assert.equal((await own()).bio, "Edited bio");
  assert.equal((await patch({ username: legacy, bio: "x" }, "https://example.invalid")).status, 403);
  assert.equal((await patch({ username: legacy, bio: "x", instagram: "surf_cr" }, app, null)).status, 401);

  // A handle: saved without @ and in lowercase, public only through the profile, and removable.
  result = await patch({ username: legacy, bio: "Edited bio", instagram: " @Surf.CR " });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { username: legacy, bio: "Edited bio", instagram: "surf.cr" });
  assert.equal((await own()).instagram, "surf.cr");
  let page = await publicPage(legacy);
  assert.equal(page.status, 200);
  assert.ok(page.html.includes(link("surf.cr")), "The profile links to the validated handle");
  const anchor = page.html.match(/<a [^>]*instagram\.com[^>]*>/)?.[0] ?? "";
  assert.ok(anchor.includes('target="_blank"') && anchor.includes('rel="noopener noreferrer nofollow ugc"'), anchor);
  // The page's own data payload repeats the link; nothing else may reference Instagram, and nothing loads from it.
  assert.deepEqual([...new Set(page.html.match(/https:\/\/[^\s"'<>\\]*instagram\.com[^\s"'<>\\]*/g) ?? [])], ["https://www.instagram.com/surf.cr/"]);
  assert.doesNotMatch(page.html, /<(iframe|img|script|link|embed)[^>]*instagram\.com/i, "No embed or resource loads from Instagram");
  assert.equal((await guest.rpc("public_profile", { p_username: legacy }).single()).data?.instagram, "surf.cr");

  // An older two-field request neither erases nor changes it.
  assert.equal((await patch({ username: legacy, bio: "Two fields" })).status, 200);
  assert.equal((await own()).instagram, "surf.cr");
  assert.equal(
    (await client.rpc("save_public_profile", { p_username: legacy, p_bio: "Direct two fields" })).data, "saved");
  assert.equal((await own()).instagram, "surf.cr");

  // Refused handles change nothing and return a field error.
  for (const bad of ["https://instagram.com/x", "a b", "a/b", "a..b", ".x", "x.", "x".repeat(31), "ñandú", "@", "explore", 5, {}]) {
    result = await patch({ username: legacy, bio: "Changed", instagram: bad });
    assert.equal(result.status, 422, String(bad));
    assert.deepEqual(await result.json(), { error: "profileInstagramInvalid" });
  }
  assert.equal((await own()).bio, "Direct two fields");
  assert.equal((await own()).instagram, "surf.cr");

  // The same format rules in the database as in the browser parser, on the same samples.
  const samples = ["surf_cr", "a", "a.b_c", "_x", "Surf.CR", "@surf_cr", "  spaced  ", "x".repeat(30), "x".repeat(31),
    "a..b", ".a", "a.", "a b", "a/b", "ñandú", "@@x", "p", "reel", "9", "A_B.C-D"];
  for (const sample of samples) {
    const expected = parseInstagramHandle(sample);
    const saved = await client.rpc("save_public_profile", {
      p_username: legacy, p_bio: "Samples", p_instagram: sample, p_change_instagram: true });
    assert.ifError(saved.error);
    if (expected.error) assert.equal(saved.data, "instagram_invalid", sample);
    else {
      assert.equal(saved.data, "saved", sample);
      assert.equal((await own()).instagram, expected.handle, sample);
      if (expected.handle) assert.equal(instagramProfileUrl(expected.handle), `https://www.instagram.com/${expected.handle}/`);
    }
  }
  assert.equal(instagramProfileUrl("https://instagram.com/x"), null);
  assert.equal(instagramProfileUrl("a b"), null);
  assert.equal(instagramProfileUrl(null), null);

  // A hidden profile publishes nothing, then removal removes the link.
  assert.equal((await patch({ username: legacy, bio: "Visible", instagram: "surf.cr" })).status, 200);
  assert.equal((await client.rpc("set_public_profile_hidden", { p_hidden: true })).data, "saved");
  assert.equal((await publicPage(legacy)).status, 404);
  assert.equal((await guest.rpc("public_profile", { p_username: legacy }).maybeSingle()).data, null);
  assert.equal((await client.rpc("set_public_profile_hidden", { p_hidden: false })).data, "saved");
  assert.ok((await publicPage(legacy)).html.includes(link("surf.cr")));
  assert.equal((await patch({ username: legacy, bio: "Visible", instagram: null })).status, 200);
  page = await publicPage(legacy);
  assert.equal(page.status, 200);
  assert.ok(!page.html.includes("instagram.com"), "A removed handle leaves no link");
  assert.equal((await own()).instagram, null);

  // New names: the route and a direct RPC call both apply the policy; refusals change nothing.
  const refusals: [string, string][] = [
    ["f_u_c_k_you", "profileUsernameInappropriate"], ["N1gger_surf", "profileUsernameInappropriate"],
    ["hij0_de_puta", "profileUsernameInappropriate"], ["admin", "profileUsernameReserved"],
    ["b34chh3r0", "profileUsernameReserved"], ["moderator_cr", "profileUsernameReserved"],
  ];
  for (const [name, code] of refusals) {
    result = await patch({ username: name, bio: "Nope" });
    assert.equal(result.status, 422, name);
    assert.deepEqual(await result.json(), { error: code });
    const direct = await client.rpc("save_public_profile", { p_username: name, p_bio: "Nope" });
    assert.equal(direct.data, code === "profileUsernameReserved" ? "reserved" : "inappropriate", name);
  }
  assert.equal((await own()).username, legacy);
  assert.equal((await own()).bio, "Visible");
  for (const name of ["dominical", "scunthorpe_fc", "playa_conchal"]) {
    const free = `${name}_${randomUUID().slice(0, 6)}`.slice(0, 30);
    result = await patch({ username: free, bio: "Fine" });
    assert.equal(result.status, 200, name);
    assert.equal((await own()).username, free);
  }
  // A name that has been given up is judged as a new name.
  assert.equal((await patch({ username: legacy, bio: "Back" })).status, 422);
});

test("HERO-8 follow-up: out-of-date forms, overlapping saves, the five innocent names and profile photos", {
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
  const opts = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(api) } };
  const admin = createClient(api, service, opts);
  const guest = createClient(api, publishable, opts);
  const sessions = await createBetterAuthSessionFixture(app, fixtureSql);
  const ids = new Set<string>();
  const connections: Client[] = [];
  t.after(async () => {
    try {
      await Promise.allSettled(connections.map((connection) => connection.end()));
      await sessions.close();
    } finally {
      for (const id of ids) await deleteAccountAndMedia(admin, id);
    }
  });
  const http = pinnedFetch(app);

  const email = `hero8-stale-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user);
  const id = data.user.id;
  ids.add(id);
  const client = createClient(api, publishable!, opts);
  await signInFixtureByEmail(admin, client, email);
  const cookie = await sessions.cookie(id, email);
  const patch = (body: unknown) => http(app + "/api/profile", { method: "PATCH", headers: {
    Origin: app, "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
  const own = async () => (await client.rpc("own_public_profile").single()).data as
    { username: string | null; bio: string | null; instagram: string | null; avatar_version: string | null; hidden: boolean };
  const publicPage = async (name: string) => {
    const response = await http(`${app}/u/${name}`);
    return { status: response.status, html: await response.text() };
  };
  const unique = randomUUID().replaceAll("-", "").slice(0, 8);
  const name = `stale_${unique}`;

  // Names that merely look like refused words are allowed; stretched spellings are not.
  // (Each is judged on the authoritative write path: the route and the direct RPC.)
  for (const innocent of ["penne_lover", "putto", "rappe", "kunta", "cys"]) {
    const direct = await client.rpc("save_public_profile", { p_username: innocent, p_bio: "Innocent" });
    assert.equal(direct.data, "saved", innocent);
    assert.equal((await patch({ username: innocent })).status, 200, innocent);
  }
  for (const refused of ["kkkk", "kkkkk", "k_k_k_k", "fuuck", "kunt"]) {
    assert.equal((await client.rpc("save_public_profile", { p_username: refused, p_bio: "No" })).data, "inappropriate", refused);
    const result = await patch({ username: refused });
    assert.equal(result.status, 422, refused);
    assert.deepEqual(await result.json(), { error: "profileUsernameInappropriate" });
  }
  assert.equal((await own()).username, "cys", "Refusals changed nothing");

  // A request must name something to change; each name is optional and the rest stays as it was.
  assert.equal((await patch({})).status, 400);
  let result = await patch({ username: name, bio: "First bio", instagram: "Old.Handle" });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { username: name, bio: "First bio", instagram: "old.handle" });

  // Another tab removes the handle. This tab still shows it and only edits the bio:
  // the request carries the bio alone, so the handle stays removed and is not republished.
  result = await patch({ instagram: null });
  assert.deepEqual(await result.json(), { username: name, bio: "First bio", instagram: null });
  result = await patch({ bio: "Edited in a stale tab" });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { username: name, bio: "Edited in a stale tab", instagram: null });
  let page = await publicPage(name);
  assert.equal(page.status, 200);
  assert.ok(!page.html.includes("instagram.com"), "A stale bio save republished the removed handle");

  // The reverse: the handle is removed from a stale tab, whose username and bio are old.
  assert.equal((await patch({ username: name, bio: "Newer bio", instagram: "back.again" })).status, 200);
  result = await patch({ instagram: null });
  assert.deepEqual(await result.json(), { username: name, bio: "Newer bio", instagram: null },
    "Removing the handle must not rewrite the username or bio");
  assert.deepEqual(await patch({ instagram: "again.handle" }).then((response) => response.json()),
    { username: name, bio: "Newer bio", instagram: "again.handle" });
  const renamed = `${name}_b`;
  assert.equal((await patch({ username: renamed })).status, 200);
  // A stale tab that still knows the old username and edits only the bio does not rename it back.
  result = await patch({ bio: "Third bio" });
  assert.deepEqual(await result.json(), { username: renamed, bio: "Third bio", instagram: "again.handle" });
  assert.equal((await publicPage(name)).status, 404);
  assert.ok((await publicPage(renamed)).html.includes('href="https://www.instagram.com/again.handle/"'));

  // The earlier two-field call still works and keeps the handle, with the route's field flags unset.
  const old = await client.rpc("save_public_profile", { p_username: renamed, p_bio: "Two fields" });
  assert.equal(old.data, "saved");
  assert.equal((await own()).instagram, "again.handle");
  assert.equal((await own()).bio, "Two fields");

  // An explicit NULL is not "no": every change flag refuses it before anything is written.
  for (const flags of [{ p_change_username: null }, { p_change_bio: null }, { p_change_instagram: null }]) {
    const refused = await client.rpc("save_public_profile", {
      p_username: renamed, p_bio: "Must not be written", p_instagram: "must.not", ...flags });
    assert.ifError(refused.error);
    assert.equal(refused.data, "invalid_request", JSON.stringify(flags));
  }
  assert.deepEqual([(await own()).bio, (await own()).instagram], ["Two fields", "again.handle"]);

  // The write succeeds but reading the saved profile back fails: the answer says so and names only
  // what this request wrote, so a missing detail is never mistaken for a removed one. The fault is
  // scoped to this one account by test infrastructure (no grant is changed); a second, unrelated
  // account is saved normally while it is armed.
  const bystanderEmail = `hero8-bystander-${randomUUID()}@example.test`;
  const bystanderUser = await admin.auth.admin.createUser({ email: bystanderEmail, email_confirm: true });
  assert.ifError(bystanderUser.error);
  assert.ok(bystanderUser.data.user);
  const bystander = bystanderUser.data.user.id;
  ids.add(bystander);
  const bystanderCookie = await sessions.cookie(bystander, bystanderEmail);
  const bystanderPatch = (body: unknown) => http(app + "/api/profile", { method: "PATCH", headers: {
    Origin: app, "Content-Type": "application/json", Cookie: bystanderCookie }, body: JSON.stringify(body) });
  assert.equal((await bystanderPatch({ username: `bystander_${unique}`, bio: "Not part of the fault" })).status, 200);
  const fault = ownerReadFault(fixtureSql, id);
  t.after(() => fault.clear());
  const baseline = fault.snapshot();
  for (const [change, answer] of [
    [{ bio: "Saved without a readback" }, { verified: false, bio: "Saved without a readback" }],
    [{ instagram: null }, { verified: false, instagram: null }],
  ] as const) {
    fault.arm();
    try {
      // While armed: another account is unaffected, grants are unchanged, and no other account is marked.
      assert.equal(fault.snapshot(), baseline);
      const other = await bystanderPatch({ bio: `Bystander during ${JSON.stringify(change)}` });
      assert.equal(other.status, 200);
      assert.deepEqual(Object.keys(await other.json()).sort(), ["bio", "instagram", "username"], "Another account's save is read back as usual");
      const unverified = await patch(change);
      assert.equal(unverified.status, 200);
      assert.deepEqual(await unverified.json(), answer);
      assert.ok(fault.faulted(), "The faulted account's own read is the one that failed");
      assert.equal((await bystanderPatch({ bio: "Still fine" })).status, 200);
    } finally {
      fault.clear();
    }
    assert.equal(fault.snapshot(), baseline, "Clearing the fault leaves nothing behind");
    assert.equal(fault.faulted(), false);
  }
  assert.deepEqual([(await own()).bio, (await own()).instagram], ["Saved without a readback", null]);
  assert.equal((await patch({ instagram: "again.handle", bio: "Two fields" })).status, 200);

  // Overlapping saves of different details both land, whichever runs first.
  for (let round = 0; round < 6; round++) {
    const [a, b] = await Promise.all([patch({ bio: `Bio ${round}` }), patch({ instagram: `Handle.${round}` })]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.deepEqual([(await own()).bio, (await own()).instagram], [`Bio ${round}`, `handle.${round}`]);
  }
  const [removed, edited] = await Promise.all([patch({ instagram: null }), patch({ bio: "Last bio" })]);
  assert.deepEqual([removed.status, edited.status], [200, 200]);
  assert.deepEqual([(await own()).bio, (await own()).instagram], ["Last bio", null]);
  page = await publicPage(renamed);
  assert.equal(page.status, 200);
  assert.ok(!page.html.includes("instagram.com"), "Guests see no handle after the overlapping removal");

  // Overlapping saves of the username: the owner row is locked before the saved name is
  // read, so a save that follows another judges the name it finds, never the one just given up.
  const legacy = `fuck_${unique}`;
  fixtureSql("update public.profiles set username = :'name' where id = :'id';", { id, name: legacy });
  assert.equal((await own()).username, legacy);
  const connect = async () => {
    const connection = new Client({ connectionString: fixtureDatabaseUrl(database).href });
    await connection.connect();
    connections.push(connection);
    return connection;
  };
  const [first, second, observer] = [await connect(), await connect(), await connect()];
  const asOwner = async (connection: Client) => {
    await connection.query("begin");
    await connection.query("set local role authenticated");
    await connection.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", sub: id })]);
  };
  await asOwner(first);
  await asOwner(second);
  const clean = `clean_${unique}`;
  // The first save renames the legacy name away and stays uncommitted.
  assert.equal((await first.query("select public.save_public_profile($1, $2) as r", [clean, "Renamed"])).rows[0].r, "saved");
  const { rows: [{ pid }] } = await second.query("select pg_backend_pid() as pid");
  // The second save asks to go back to the legacy name, which only a stale reader would let through.
  const back = second.query("select public.save_public_profile($1, $2) as r", [legacy, "Back again"]);
  let waiting = false;
  for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
    waiting = (await observer.query("select wait_event_type from pg_stat_activity where pid = $1", [pid])).rows[0]?.wait_event_type === "Lock";
    if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(waiting, "The second save did not wait for the first");
  await first.query("commit");
  assert.equal((await back).rows[0].r, "inappropriate", "The legacy exception restored a name that had been given up");
  await second.query("rollback");
  assert.deepEqual([(await own()).username, (await own()).bio], [clean, "Renamed"]);
  assert.equal((await publicPage(legacy)).status, 404);
  assert.equal((await publicPage(clean)).status, 200);

  // Profile photos: shown normally from the profile route, never through the image optimizer, gone when hidden.
  const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: "teal" } }).jpeg().toBuffer();
  const uploaded = await http(app + "/api/profile/avatar", { method: "PUT", headers: {
    Origin: app, "Content-Type": "image/jpeg", Cookie: cookie }, body: photo });
  assert.equal(uploaded.status, 200);
  const { version } = await uploaded.json() as { version: string };
  const source = `/api/profile/avatar/${clean}?v=${version}`;
  const shown = await http(app + source);
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get("content-type"), "image/webp");
  assert.equal(shown.headers.get("cache-control"), "private, no-store");
  assert.ok((await publicPage(clean)).html.includes(`/api/profile/avatar/${clean}?v=${version}`));
  const optimized = (url: string) => http(`${app}/_next/image?url=${encodeURIComponent(url)}&w=64&q=75`);
  for (const url of [source, `/api/profile/avatar/${clean}`, `/api/media/${randomUUID()}?preview=card`,
    `http://127.0.0.1:1${source}`, `//example.invalid${source}`]) {
    const response = await optimized(url);
    assert.notEqual(response.status, 200, `The image optimizer served ${url.split("?")[0]}`);
    assert.ok(!(response.headers.get("content-type") ?? "").startsWith("image/"), "The optimizer returned an image");
  }
  assert.equal((await optimized("/coastal/beachhero-coastal.png")).status, 200, "Static brand images stay optimizable");
  assert.equal((await client.rpc("set_public_profile_hidden", { p_hidden: true })).data, "saved");
  assert.equal((await http(app + source)).status, 404, "A hidden profile's photo is gone");
  assert.equal((await publicPage(clean)).status, 404);
  assert.notEqual((await optimized(source)).status, 200);
  assert.equal((await guest.rpc("public_profile_avatar", { p_username: clean, p_version: version })).data, null);
});
