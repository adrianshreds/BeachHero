import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createLocalJWKSet, jwtVerify } from "jose";
import { Pool } from "pg";
import sharp from "sharp";
import type { Page, Route } from "playwright";
import {
  assertDecodedFixturePhoto, assertGuest, assertNoOverflow, launchTestBrowser, localUrl, newMobilePage, searchForm,
} from "./lib/browser-harness.mts";
import { clipFixture, fixtureMediaTools } from "./lib/clip-duration-media.mts";
import { fixtureUpload, publishRenditionFixture } from "./lib/published-rendition-fixture.mts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { createBetterAuthSessionFixture } from "./lib/better-auth-session-fixture.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";
import { betterAuthDatabaseUrl, fixtureDatabaseUrl, pinnedFetch } from "../src/lib/loopback-policy.ts";
import { storagePathFor } from "../src/lib/media/rules.ts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";

const VIEWPORT = { width: 375, height: 844 };
const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const CLIP = fileURLToPath(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const PASSWORD_ERROR = "Could not sign in with that password. Use an email link to sign in.";
const NOTICE = /^Check your email for a sign-in link\./;
const REALM = "urn:beachhero:identity:better-auth:primary";
const PROXY_HEADERS = { "x-forwarded-host": "0.0.0.0:3000", "x-forwarded-proto": "http" };

async function mailLink(mailUrl: string, appUrl: string, email: string, previous?: string, native = false) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const search = new URL("/api/v1/search", mailUrl);
    search.searchParams.set("query", `to:${email}`);
    const results = await pinnedFetch(mailUrl)(search);
    assert.equal(results.status, 200, "Mailpit search failed");
    const { messages } = await results.json() as { messages: { ID: string }[] };
    const message = messages[0];
    if (message && message.ID !== previous) {
      const detail = await pinnedFetch(mailUrl)(new URL(`/api/v1/message/${message.ID}`, mailUrl));
      assert.equal(detail.status, 200, "Mailpit lookup failed");
      const { Text, HTML } = await detail.json() as { Text: string; HTML: string };
      const href = (native
        ? Text.match(/https?:\/\/\S+\/auth\/v1\/verify\?\S+/)
        : Text.match(/https?:\/\/\S+\/auth\/callback\?\S+/))?.[0];
      if (!href) throw new Error("No clickable authentication link");
      const anchor = HTML.match(/href="([^"]+)"/)?.[1];
      if (!anchor || anchor.replaceAll("&amp;", "&") !== href) throw new Error("Missing clickable email button");
      const link = new URL(href);
      if (link.origin !== appUrl) throw new Error("Email link has an unexpected origin");
      if (native) {
        const redirect = new URL(link.searchParams.get("redirect_to") ?? "");
        assert.equal(redirect.origin, localUrl("APP_URL"));
        assert.equal(redirect.pathname, "/auth/link-existing/callback");
      }
      return { id: message.ID, link };
    }
    await setTimeout(250);
  }
  throw new Error("The local inbox did not receive the expected message");
}

async function requestLink(page: Page, email: string) {
  const form = page.getByRole("form", { name: "Sign in with an email link" });
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByRole("button", { name: "Send sign-in link" }).tap();
  const notice = form.getByRole("status").filter({ hasText: NOTICE });
  await notice.waitFor();
  return notice.textContent();
}

async function redeem(page: Page, link: URL, destination: string) {
  const callback = "**/auth/callback?token=*";
  await page.route(callback, (route) => route.continue({ headers: { ...route.request().headers(), ...PROXY_HEADERS } }));
  const response = page.waitForResponse((res) => new URL(res.url()).pathname === "/auth/callback");
  try {
    await page.goto(link.href);
    assert.equal((await response).headers().location, destination);
  } catch {
    const actual = await response.then((res) => res.headers().location, () => undefined);
    const path = actual ? new URL(actual, "http://127.0.0.1").pathname : "no redirect";
    throw new Error(`Email callback did not reach the expected route (got ${path})`);
  } finally {
    await page.unroute(callback);
  }
}

async function signOut(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Sign out" }).tap();
  await page.waitForURL((url) => url.pathname === "/");
  await page.getByRole("main").getByRole("link", { name: "Share a capture", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
  await assertGuest(page);
}

async function passwordSignIn(page: Page, email: string, password: string, expectFailure = false) {
  const form = page.getByRole("form", { name: "Sign in with a password" });
  if (!await form.isVisible()) await page.getByText("Use a password", { exact: true }).tap();
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByLabel("Password", { exact: true }).fill(password);
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  if (expectFailure) await form.getByRole("alert").filter({ hasText: PASSWORD_ERROR }).waitFor();
}

async function requestSettingsProof(page: Page) {
  const form = page.getByRole("form", { name: "Verify email for password setup" });
  await form.getByRole("button", { name: "Send verification link" }).tap();
  await form.getByRole("status").filter({ hasText: NOTICE }).waitFor();
}

async function fillPassword(page: Page, value: string, button: string) {
  const form = page.getByRole("form", { name: "Set a password" });
  await form.getByLabel("New password", { exact: true }).fill(value);
  await form.getByLabel("Confirm password", { exact: true }).fill(value);
  await form.getByRole("button", { name: button }).tap();
}

function fixtureClients(api: string) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  assert.ok(serviceKey && publicKey);
  const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(api) } };
  return { admin: createClient(api, serviceKey, options), native: createClient(api, publicKey, options) };
}

async function requestNativeLink(page: Page, mail: string, api: string, email: string, previous: string) {
  const form = page.getByRole("form", { name: "Confirm your existing account" });
  await form.getByRole("button").tap();
  await form.getByRole("status").waitFor();
  return (await mailLink(mail, api, email, previous, true)).link;
}

function fixtureDb() {
  const value = process.env.SUPABASE_DB_URL;
  assert.ok(value, "SUPABASE_DB_URL is required for the synthetic ownership fixture");
  const url = fixtureDatabaseUrl(value);
  assert.equal(url.hostname, "127.0.0.1");
  assert.notEqual(url.port, "54322", "Run this test against the disposable preview, not the default stack");
  return new Pool({ connectionString: url.href, max: 1 });
}

async function followContextSignIn(page: Page, app: string, destination: string, entry: "account" | "profile") {
  await page.goto(app + destination);
  const profile = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sign in", exact: true });
  const account = page.getByRole("link", { name: "BeachHero account sign in", exact: true });
  for (const control of [profile, account]) {
    const href = await control.getAttribute("href");
    assert.ok(href);
    assert.equal(new URL(href, app).searchParams.get("next"), destination);
  }
  await (entry === "profile" ? profile : account).click();
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === destination);
}

async function verifyShaka(page: Page, guest: Page, capture: string) {
  const status = (viewer: Page, count: string) => viewer.getByRole("status").filter({ hasText: new RegExp(`^${count}$`) });
  const control = page.getByRole("button", { name: "Shaka", exact: true });
  const focused = () => control.evaluate((button) => document.activeElement === button);
  let posts = 0;
  let hold = Promise.withResolvers<void>();
  let started = Promise.withResolvers<void>();
  const route = async (request: Route) => {
    if (request.request().method() === "POST" && request.request().headers()["next-action"]) {
      posts++;
      started.resolve();
      await hold.promise;
    }
    await request.continue();
  };
  await page.route(capture, route);
  try {
    await page.getByRole("button", { name: "Shaka", pressed: false }).waitFor();
    await status(page, "0 Shakas").waitFor();
    await control.focus();
    await page.keyboard.press("Space");
    await started.promise;
    await page.waitForFunction(() => document.querySelector(".capture-shaka button")?.getAttribute("aria-busy") === "true");
    assert.equal(await focused(), true, "The Shaka button retains keyboard focus while a request is pending");
    await page.keyboard.press("Space");
    await page.keyboard.press("Space");
    hold.resolve();
    await page.getByRole("button", { name: "Shaka", pressed: true }).waitFor();
    await status(page, "1 Shaka").waitFor();
    assert.equal(await focused(), true, "Focus stays on Shaka after adding");
    assert.equal(posts, 1, "Repeated key presses submit just one request");
    await assertNoOverflow(page);
    await guest.goto(capture);
    await status(guest, "1 Shaka").waitFor();
    assert.equal(await guest.getByRole("button", { name: "Shaka", exact: true }).count(), 0);

    // The second intentional press uses existing focus without a click or reload.
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Shaka", pressed: false }).waitFor();
    await status(page, "0 Shakas").waitFor();
    assert.equal(await focused(), true, "Focus stays on Shaka after removing");
    assert.equal(posts, 2, "Only the two intentional actions were submitted");
    await guest.reload();
    await status(guest, "0 Shakas").waitFor();

    hold = Promise.withResolvers<void>();
    started = Promise.withResolvers<void>();
    await page.keyboard.press("Space");
    await started.promise;
    const elsewhere = page.getByRole("link", { name: "Back to results", exact: true });
    await elsewhere.focus();
    hold.resolve();
    await status(page, "1 Shaka").waitFor();
    assert.equal(await elsewhere.evaluate((element) => document.activeElement === element), true,
      "Settling the action does not take back focus the viewer moved");
    await control.click();
    await status(page, "0 Shakas").waitFor();
  } finally {
    hold.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
}

async function verifyShakaRefresh(
  page: Page, guest: Page, capture: string, control: Awaited<ReturnType<typeof publishedDownloadFixture>>["native"],
) {
  const button = page.getByRole("button", { name: "Shaka", pressed: false });
  const count = (viewer: Page, text: string) => viewer.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) });
  // Change the same account's reaction in another tab, then exercise a
  // same-route refresh through Next's browser debugging interface.
  const second = await page.context().newPage();
  try {
    await second.goto(capture);
    await second.getByRole("button", { name: "Shaka", pressed: false }).click();
    await count(second, "1 Shaka").waitFor();
    await button.focus();
    await page.evaluate(() => {
      const next = (window as Window & { next: { router: { refresh(): void } } }).next;
      next.router.refresh();
    });
    const refreshed = page.getByRole("button", { name: "Shaka", pressed: true });
    await refreshed.waitFor();
    await count(page, "1 Shaka").waitFor();
    assert.equal(await refreshed.evaluate((element) => document.activeElement === element), true,
      "A same-capture refresh uses authoritative props with focus intact");
  } finally {
    await second.close();
  }

  // The ordinary preview has no fault injector. --checks supplies the private
  // fixture path to its app process and this browser test.
  const fixture = process.env.BEACHHERO_TEST_SHAKA_FAULT;
  if (!fixture) {
    await page.keyboard.press("Space");
    await count(page, "0 Shakas").waitFor();
    return;
  }

  assert.equal(await readFile(fixture, "utf8"), "null");
  const db = fixtureDb();
  const mediaId = new URL(capture).pathname.split("/").at(-1);
  const retry = page.getByRole("button", { name: "Retry Shaka count", exact: true });
  const trace = async () => (await readFile(`${fixture}.log`, "utf8")).trim().split("\n");
  async function assertReadOnly(since: number) {
    const operations = (await trace()).slice(since);
    assert.ok(operations.length > 0 && operations.every((operation) => operation === "read"),
      "Retry only called the read RPC");
  }
  async function setFault(scope: { accountId: string; mediaId: string; failReads: boolean } | null) {
    const next = `${fixture}.next`;
    await writeFile(next, JSON.stringify(scope), { mode: 0o600 });
    await rename(next, fixture!);
  }
  try {
    const { rows: [owner] } = await db.query<{ owner_id: string }>(
      "select owner_id from public.media where id = $1", [mediaId],
    );
    assert.ok(owner && mediaId, "The fault must target the fixture capture and its owner");
    const scope = { accountId: owner.owner_id, mediaId, failReads: true };
    await setFault(scope);

    await page.reload();
    await count(page, "Shaka count unavailable").waitFor();
    assert.equal(await retry.getAttribute("aria-pressed"), null);
    assert.equal(await page.getByRole("button", { name: "Shaka", exact: true }).count(), 0);
    const before = (await trace()).length;
    await retry.focus();
    const read = page.waitForResponse((response) => response.url() === capture &&
      response.request().method() === "POST" && Boolean(response.request().headers()["next-action"]));
    await page.keyboard.press("Space");
    assert.equal((await read).status(), 200);
    await count(page, "Shaka count unavailable").waitFor();
    await page.waitForFunction(() => document.querySelector(".capture-shaka button")?.getAttribute("aria-busy") === "false");
    assert.equal(await retry.evaluate((element) => document.activeElement === element), true);
    await assertReadOnly(before);

    // The real signed-in control account and the guest on the same app can
    // still read this capture while the fixture owner's read is failing.
    const controlRead = await control.rpc("capture_shakas", { p_media_id: mediaId }).single();
    assert.ifError(controlRead.error);
    assert.deepEqual(controlRead.data, { shaka_count: 1, viewer_has_shaka: false });
    const grant = await db.query("select has_function_privilege('authenticated', 'public.capture_shakas(uuid)', 'execute') as allowed");
    assert.equal(grant.rows[0].allowed, true);
    await guest.reload();
    await count(guest, "1 Shaka").waitFor();

    await setFault({ ...scope, failReads: false });
    const beforeRecovery = (await trace()).length;
    await page.keyboard.press("Space");
    const recovered = page.getByRole("button", { name: "Shaka", pressed: true });
    await recovered.waitFor();
    await count(page, "1 Shaka").waitFor();
    assert.equal(await recovered.evaluate((element) => document.activeElement === element), true,
      "Retry recovers the existing reaction without moving focus");
    await assertReadOnly(beforeRecovery);
    const beforeRemoval = (await trace()).length;
    await page.keyboard.press("Space");
    await count(page, "0 Shakas").waitFor();
    const removal = (await trace()).slice(beforeRemoval);
    assert.equal(removal.filter((operation) => operation === "write").length, 1,
      "The observer records the intentional removal");
  } finally {
    try {
      await setFault(null);
    } finally {
      await db.end();
    }
  }
}

test("HERO-1/2/6: local Better Auth signup and contextual return, Shakas and Settings-only passwords", { timeout: 100_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const id = randomUUID();
  const email = `photographer-${id}@example.test`;
  const password = `Synthetic1-${randomUUID()}`;
  const replacement = `Replacement2-${randomUUID()}`;
  const caption = `Better Auth photo ${id}`;
  const browser = await launchTestBrowser(t);
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "en-US", isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const guest = await newMobilePage(browser, VIEWPORT);
  const bad = await fetch(`${app}/auth/callback?error=access_denied`, { redirect: "manual", headers: PROXY_HEADERS });
  assert.equal(bad.status, 303);
  assert.equal(bad.headers.get("location"), "/login?next=%2Fupload&error=link");

  const { mediaId, native } = await publishedDownloadFixture(t);
  const publicCapture = `/media/${mediaId}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await followContextSignIn(page, app, publicCapture, "account");
  // Exercise the real Shaka return using the same sign-in request. The local
  // browser suite shares a single client mail allowance.
  await page.goto(app + publicCapture);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole("link", { name: "Sign in to give a Shaka", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === publicCapture);
  await assertGuest(page);
  await assertNoOverflow(page);
  const notice = await requestLink(page, email);
  const first = await mailLink(mail, app, email);
  await redeem(guest, first.link, "/login?next=%2Fupload&error=link");
  const originalIntent = (await page.context().cookies()).find((cookie) => cookie.name === "bh-link-intent");
  assert.ok(originalIntent, "The initiating browser has a link intent");
  await redeem(page, first.link, publicCapture);
  await page.getByRole("link", { name: "Download photo", exact: true }).waitFor();
  await verifyShaka(page, guest, app + publicCapture);
  await page.setViewportSize(VIEWPORT);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Publish a capture", exact: true }).tap();
  const upload = page.getByRole("heading", { name: "Publish a capture", exact: true });
  await upload.waitFor();
  await page.reload();
  await upload.waitFor();
  assert.ok((await page.context().cookies()).some((cookie) => cookie.httpOnly && cookie.name.endsWith("session_token")));

  let detail: string | null = null;
  let clipDetail: string | null = null;
  for (const fixture of [
    { file: PHOTO, caption },
    { file: CLIP, caption: `Better Auth clip ${id}` },
  ]) {
    if (detail) await page.goto(`${app}/upload`);
    await page.getByLabel("Photo or short clip", { exact: true }).setInputFiles(fixture.file);
    await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption({ label: "Pavones" });
    await page.getByLabel("Date you shot it", { exact: true }).fill("2000-03-02");
    await page.getByLabel("Caption (optional)", { exact: true }).fill(fixture.caption);
    await page.getByRole("button", { name: "Upload and publish", exact: true }).tap();
    const published = page.getByRole("status").filter({ hasText: /^Published\./ });
    await published.waitFor();
    const href = await published.getByRole("link", { name: "View it", exact: true }).getAttribute("href");
    assert.match(href ?? "", /^\/media\/[\da-f-]{36}$/);
    if (fixture.file === PHOTO) detail = href;
    else clipDetail = href;
  }
  assert.ok(clipDetail);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(app + clipDetail);
  await verifyShaka(page, guest, app + clipDetail);
  await verifyShakaRefresh(page, guest, app + clipDetail, native);
  await page.setViewportSize(VIEWPORT);

  await signOut(page);
  await page.context().addCookies([originalIntent]);
  await redeem(page, first.link, "/login?next=%2Fupload&error=link");
  await assertGuest(page);
  await page.goto(`${app}/login`);
  await passwordSignIn(page, email, password, true);
  await passwordSignIn(page, `unknown-${id}@example.test`, password, true);

  const filtered = "/gallery?beach=pavones&date=2000-03-02";
  await page.setViewportSize({ width: 320, height: 568 });
  await followContextSignIn(page, app, filtered, "profile");
  assert.equal(await requestLink(page, email), notice);
  const returning = await mailLink(mail, app, email, first.id);
  await redeem(page, returning.link, filtered);
  const results = page.getByRole("list", { name: "Published media" });
  await results.locator(`a[href="${publicCapture}"]`).waitFor();
  await page.setViewportSize(VIEWPORT);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings", exact: true }).tap();
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  assert.equal(await page.getByRole("form", { name: "Set a password" }).count(), 0);
  await requestSettingsProof(page);
  const settings = await mailLink(mail, app, email, returning.id);
  await redeem(page, settings.link, "/settings");
  await fillPassword(page, "onlyletters", "Enable password sign-in");
  await page.getByRole("alert").filter({ hasText: /Add a number/ }).waitFor();
  await assertNoOverflow(page);
  await fillPassword(page, password, "Enable password sign-in");
  await page.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();

  await signOut(page);
  await page.goto(`${app}/login?next=%2Fsettings`);
  await passwordSignIn(page, email, password);
  await page.waitForURL((url) => url.pathname === "/settings");
  await requestSettingsProof(page);
  const change = await mailLink(mail, app, email, settings.id);
  await redeem(page, change.link, "/settings");
  await fillPassword(page, replacement, "Change password");
  await page.waitForURL((url) => url.pathname === "/login");
  await assertGuest(page);
  await passwordSignIn(page, email, password, true);
  await passwordSignIn(page, email, replacement);
  await page.waitForURL((url) => url.pathname === "/settings");
  await page.goto(`${app}/mod`);
  await page.getByRole("alert").filter({ hasText: "Only moderators can review reports." }).waitFor();
  await signOut(page);

  await guest.goto(`${app}/gallery`);
  const search = searchForm(guest);
  await search.beach.selectOption({ label: "Pavones" });
  await search.date.fill("2000-03-02");
  await search.submit.tap();
  const card = guest.getByRole("link", { name: `View footage: ${caption} (photo)`, exact: true });
  await card.waitFor();
  assert.equal(await card.getAttribute("href"), detail);
  await card.tap();
  await assertGuest(guest);
  await assertDecodedFixturePhoto(guest.getByRole("main").getByRole("img", { name: caption, exact: true }));
});

async function publishedDownloadFixture(t: TestContext) {
  const { admin, native } = fixtureClients(localUrl("NEXT_PUBLIC_SUPABASE_URL"));
  const ownerEmail = `download-owner-${randomUUID()}@example.test`;
  const created = await admin.auth.admin.createUser({ email: ownerEmail, email_confirm: true });
  assert.ifError(created.error);
  assert.ok(created.data.user);
  const owner = created.data.user.id;
  t.after(() => deleteAccountAndMedia(admin, owner));
  await signInFixtureByEmail(admin, native, ownerEmail);

  const mediaId = randomUUID();
  const storagePath = storagePathFor(owner, mediaId, "jpg");
  const marker = "synthetic-private-location-marker";
  const bytes = await sharp(readFileSync(PHOTO)).withExif({
    IFD0: { Artist: marker }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "9/1 30/1 0/1" },
  }).jpeg().toBuffer();
  assert.equal(bytes.includes(marker), true);
  assert.ifError((await native.from("media").insert({
    id: mediaId, beach_id: "pavones", captured_on: "2000-03-02",
    kind: "photo", content_type: "image/jpeg", storage_path: storagePath,
  })).error);
  assert.ifError((await fixtureUpload(owner, storagePath, bytes, "image/jpeg")).error);
  const published = await publishRenditionFixture(native, owner, mediaId);
  assert.ok(published);
  return { mediaId, bytes: published.bytes, native, marker };
}

async function assertLandingAccountLinks(page: Page, moderator: boolean) {
  const masthead = page.getByRole("banner");
  assert.equal(await masthead.count(), 1);
  for (const viewport of [{ width: 320, height: 568 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    for (const [name, href] of [["My uploads", "/me"], ["Settings", "/settings"], ["Publish a capture", "/upload"]]) {
      const link = masthead.getByRole("link", { name, exact: true });
      await link.waitFor();
      assert.equal(await link.getAttribute("href"), href);
    }
    const reports = masthead.getByRole("link", { name: "Reports", exact: true });
    if (moderator) {
      await reports.waitFor();
      assert.equal(await reports.getAttribute("href"), "/mod");
    } else {
      assert.equal(await reports.count(), 0);
    }
    await assertNoOverflow(page);
  }
}

test("HERO-2: one BeachHero account can download, publish, and sign out", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const { mediaId, bytes, marker } = await publishedDownloadFixture(t);
  const detail = `/media/${mediaId}`;
  const downloadPath = `/api/media/${mediaId}?download=1`;

  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(app + detail);
  await assertGuest(page);
  await assertDecodedFixturePhoto(page.getByRole("main").getByRole("img", { name: "Surf photo" }));
  const guestDownload = await page.request.get(app + downloadPath, { maxRedirects: 0 });
  assert.equal(guestDownload.status(), 303);
  assert.equal(new URL(guestDownload.headers().location, app).searchParams.get("next"), detail);
  await page.getByRole("link", { name: "Sign in to download" }).tap();
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === detail);
  const email = `shared-account-${randomUUID()}@example.test`;
  await requestLink(page, email);
  const link = await mailLink(mail, app, email);
  await redeem(page, link.link, detail);
  assert.equal(await page.getByRole("heading", { name: "Your upload", exact: true }).count(), 0);

  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download photo", exact: true }).tap();
  const file = await downloading;
  assert.equal(file.suggestedFilename(), `beachhero-${mediaId}.webp`);
  const download = readFileSync(await file.path());
  assert.deepEqual(download, bytes);
  assert.equal(download.includes(marker), false);
  assert.equal((await sharp(download).metadata()).exif, undefined);

  await page.goto(app);
  await assertLandingAccountLinks(page, false);
  await page.getByRole("banner").getByRole("link", { name: "Publish a capture", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/upload");
  await page.getByLabel("Photo or short clip").setInputFiles(PHOTO);
  await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption("pavones");
  await page.getByLabel("Date you shot it").fill("2000-03-02");
  await page.getByLabel("Caption (optional)").fill("Shared account publication");
  await page.getByRole("button", { name: "Upload and publish", exact: true }).tap();
  const published = page.getByRole("status").filter({ hasText: /^Published\./ });
  await published.getByRole("link", { name: "View it" }).tap();
  await page.getByRole("heading", { name: "Your upload", exact: true }).waitFor();

  await page.goto(app);
  await page.getByRole("button", { name: "Sign out", exact: true }).tap();
  await page.getByRole("link", { name: "Sign in", exact: true }).waitFor();
  await page.goto(app + detail);
  await page.getByRole("link", { name: "Sign in to download" }).waitFor();
  assert.equal((await page.request.get(app + downloadPath, { maxRedirects: 0 })).status(), 303);
  await page.goto(app + "/upload");
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
});

test("HERO-1: an expired email link leaves the visitor signed out", async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const email = `expired-${randomUUID()}@example.test`;
  const database = betterAuthDatabaseUrl(process.env.BEACHHERO_AUTH_DB_URL ?? "");
  const authDb = new Pool({ connectionString: database.href, max: 1 });
  t.after(() => authDb.end());
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);

  await page.goto(`${app}/login`);
  await requestLink(page, email);
  const { link } = await mailLink(mail, app, email);
  const expired = await authDb.query(`update better_auth.verification
    set "expiresAt" = now() - interval '1 minute'
    where identifier like 'magic-link:%' and value::jsonb->>'email' = $1`, [email]);
  assert.equal(expired.rowCount, 1);
  await redeem(page, link, "/login?next=%2Fupload&error=link");
  await assertGuest(page);
});

test("HERO-1: default sign-in requires both proofs and preserves existing ownership", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const db = fixtureDb();
  t.after(() => db.end());
  const { admin, native: nativeUser } = fixtureClients(api);
  const subject = randomUUID();
  const email = `legacy-${subject}@example.test`;
  const old = await admin.auth.admin.createUser({ email, email_confirm: true, password: `Old1-${randomUUID()}` });
  assert.ifError(old.error);
  assert.ok(old.data.user);
  const owner = old.data.user.id;
  await signInFixtureByEmail(admin, nativeUser, email);
  // The earlier test-only native sign-in shares this fixture's resend cooldown.
  await setTimeout(1_100);
  const draft = randomUUID();
  const path = `${owner}/${draft}.jpg`;
  const caption = `Synthetic prior owner draft ${draft}`;
  assert.ifError((await nativeUser.from("media").insert({ id: draft, beach_id: "pavones", captured_on: "2000-03-02",
    kind: "photo", content_type: "image/jpeg", storage_path: path, caption })).error);
  assert.ifError((await fixtureUpload(owner, path, readFileSync(PHOTO), "image/jpeg")).error);

  await db.query("update public.profiles set is_moderator = true where id = $1", [owner]);

  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const other = await newMobilePage(browser, VIEWPORT);
  await other.goto(`${app}/login`);
  const otherEmail = `other-${subject}@example.test`;
  await requestLink(other, otherEmail);
  await redeem(other, (await mailLink(mail, app, otherEmail)).link, "/upload");
  assert.equal((await other.request.get(`${app}/api/media/${draft}`, { maxRedirects: 0 })).status(), 404);

  await page.goto(`${app}/login?next=%2Fme`);
  await requestLink(page, email);
  const better = await mailLink(mail, app, email);
  await redeem(page, better.link, "/auth/link-existing");
  await page.getByRole("heading", { name: "Link your existing BeachHero account" }).waitFor();
  assert.deepEqual((await db.query(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = $1`, [email])).rows, []);
  const nativeSessions = async () => (await db.query<{ count: number }>(
    "select count(*)::int from auth.sessions where user_id = $1", [owner],
  )).rows[0].count;
  assert.equal(await nativeSessions(), 1);
  const native = await requestNativeLink(page, mail, api, email, better.id);
  await page.goto(native.href);
  await page.waitForURL((url) => url.pathname === "/me");
  await page.getByText(caption, { exact: true }).waitFor();
  assert.equal(await nativeSessions(), 1, "The temporary native session was closed, preserving the prior session");
  const file = await page.request.get(`${app}/api/media/${draft}`, { maxRedirects: 0 });
  assert.equal(file.status(), 200);
  assert.deepEqual(await file.body(), readFileSync(PHOTO));
  const persisted = await db.query("select owner_id, storage_path from public.media where id = $1", [draft]);
  assert.deepEqual(persisted.rows, [{ owner_id: owner, storage_path: path }]);
  await page.goto(`${app}/mod`);
  await page.getByRole("heading", { name: "Open reports", exact: true }).waitFor();
  assert.equal(await page.getByText("Only moderators can review reports.").count(), 0);

  await page.goto(app);
  await assertLandingAccountLinks(page, true);
  await page.getByRole("banner").getByRole("link", { name: "Reports", exact: true }).click();
  await page.getByRole("heading", { name: "Open reports", exact: true }).waitFor();
  await signOut(page);
  await page.goto(`${app}/login?next=%2Fme`);
  await requestLink(page, email);
  await redeem(page, (await mailLink(mail, app, email, better.id)).link, "/me");
  await page.getByText(caption, { exact: true }).waitFor();

  const { data: { session } } = await nativeUser.auth.getSession();
  assert.ok(session);
  const { rows: [{ subject: linkedSubject }] } = await db.query(
    "select subject from beachhero_private.better_auth_identities where issuer = $1 and account_id = $2", [REALM, owner],
  );
  const transaction = await db.connect();
  try {
    await transaction.query("begin");
    // Model a second confirmed provider identity without changing the browser fixture.
    await transaction.query(`insert into auth.users (id, aud, role, email, email_confirmed_at, is_sso_user)
      values ($1, 'authenticated', 'authenticated', $2, now(), true)`, [randomUUID(), email]);
    const ambiguous = await transaction.query(`select
      beachhero_private.prepare_better_auth_sign_in($1, $2) state,
      beachhero_private.active_better_auth_account($1, $2) account,
      beachhero_private.complete_better_auth_link($1, $2, $3) linked`, [REALM, linkedSubject, owner]);
    assert.deepEqual(ambiguous.rows, [{ state: "prove", account: null, linked: false }]);
  } finally {
    await transaction.query("rollback");
    transaction.release();
  }

  // Stop deliberately between beginning and finishing to exercise a retry with
  // both original sessions present and files still stored.
  const started = await admin.rpc("begin_account_deletion", { p_user_id: owner });
  assert.ifError(started.error);
  assert.equal(started.data, 1);
  await page.goto(`${app}/me`);
  await assertGuest(page);
  assert.equal((await page.request.get(`${app}/api/media/${draft}`, { maxRedirects: 0 })).status(), 404);
  assert.deepEqual((await nativeUser.from("media").select("id").eq("id", draft)).data, []);
  assert.ok((await nativeUser.auth.refreshSession({ refresh_token: session.refresh_token })).error);
  assert.equal((await admin.rpc("finish_canonical_account_deletion", { p_user_id: owner })).error?.code, "55000");

  const finished = await deleteAccountAndMedia(admin, owner);
  assert.deepEqual(finished, { mediaRows: 1, filesRemoved: 1, userDeleted: true });
  assert.deepEqual(await deleteAccountAndMedia(admin, owner), { mediaRows: 0, filesRemoved: 0, userDeleted: false });
  const identities = await db.query(`select
    exists (select 1 from auth.users where id = $1) native,
    exists (select 1 from better_auth."user" where id = $2) better,
    exists (select 1 from beachhero_private.better_auth_identities where account_id = $1) mapping,
    exists (select 1 from beachhero_private.deleted_accounts where id = $1) tombstone`, [owner, linkedSubject]);
  assert.deepEqual(identities.rows, [{ native: false, better: false, mapping: false, tombstone: true }]);
});

test("HERO-1: pre-existing conflicting accounts retain their mappings and close the native proof session", { timeout: 45_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const db = fixtureDb();
  t.after(() => db.end());
  const { admin } = fixtureClients(api);
  const email = `conflicting-${randomUUID()}@example.test`;
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login`);
  const notice = await requestLink(page, email);
  const initial = await mailLink(mail, app, email);
  await redeem(page, initial.link, "/upload");
  const mapping = async () => (await db.query<{ account_id: string }>(
    `select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = $1`, [email],
  )).rows;
  const original = await mapping();
  assert.equal(original.length, 1);
  await signOut(page);

  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user);
  assert.notEqual(data.user.id, original[0].account_id);

  await page.goto(`${app}/login?next=%2Fme`);
  assert.equal(await requestLink(page, email), notice);
  const proof = await mailLink(mail, app, email, initial.id);
  await redeem(page, proof.link, "/auth/link-existing");
  await assertGuest(page);
  const native = await requestNativeLink(page, mail, api, email, proof.id);
  await page.goto(native.href);
  await page.getByRole("alert").filter({ hasText: "We couldn’t link those accounts." }).waitFor();
  assert.deepEqual(await mapping(), original);
  assert.deepEqual((await db.query("select id from auth.sessions where user_id = $1", [data.user.id])).rows, []);
  await page.goto(`${app}/upload`);
  await assertGuest(page);
});

test("HERO-1: discovery validates the dedicated reader's real signed access token", async () => {
  const app = localUrl("APP_URL");
  const response = await pinnedFetch(app)(`${app}/.well-known/openid-configuration`);
  assert.equal(response.status, 200);
  const metadata = await response.json();
  assert.equal(metadata.issuer, app);
  assert.equal(metadata.jwks_uri, `${app}/api/auth/jwks`);
  assert.equal(metadata.token_endpoint, `${app}/api/auth/oauth2/token`);
  const clientId = process.env.BEACHHERO_READER_CLIENT_ID;
  const clientSecret = process.env.BEACHHERO_READER_CLIENT_SECRET;
  assert.ok(clientId && clientSecret, "Run with the private preview environment");
  const audience = "https://beachhero-preview.invalid/supabase";
  const reader = await pinnedFetch(app)(metadata.token_endpoint, {
    method: "POST", body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId,
      client_secret: clientSecret, scope: "beachhero:published", resource: audience }),
  });
  assert.equal(reader.status, 200);
  const { access_token } = await reader.json();
  const keys = await pinnedFetch(app)(metadata.jwks_uri);
  assert.equal(keys.status, 200);
  const { payload } = await jwtVerify(access_token, createLocalJWKSet(await keys.json()), {
    issuer: app, audience, algorithms: ["RS256"],
  });
  assert.equal(payload.client_id, clientId);
  assert.equal(payload.scope, "beachhero:published");
  assert.equal(payload.role, "beachhero_media_reader");
});

test("HERO-1: a Better Auth-only account is revoked at deletion start and cleans up on retry", { timeout: 45_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const db = fixtureDb();
  t.after(() => db.end());
  const { admin } = fixtureClients(api);
  const email = `deletion-${randomUUID()}@example.test`;
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const returning = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login`);
  await requestLink(page, email);
  const signup = await mailLink(mail, app, email);
  await redeem(page, signup.link, "/upload");

  const { rows: [{ subject, account_id: owner }] } = await db.query(
    `select i.subject, i.account_id from beachhero_private.better_auth_identities i
       join better_auth."user" u on u.id = i.subject where i.issuer = $1 and u.email = $2`, [REALM, email],
  );
  const id = randomUUID();
  await page.getByLabel("Photo or short clip", { exact: true }).setInputFiles(PHOTO);
  await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption("pavones");
  await page.getByLabel("Date you shot it", { exact: true }).fill("2000-03-03");
  await page.getByLabel("Caption (optional)", { exact: true }).fill(`Synthetic deletion ${id}`);
  await page.getByRole("button", { name: "Upload and publish", exact: true }).tap();
  const published = page.getByRole("status").filter({ hasText: /^Published\./ });
  await published.waitFor();
  const detail = await published.getByRole("link", { name: "View it" }).getAttribute("href");
  assert.ok(detail?.startsWith("/media/"));
  const mediaId = detail?.split("/").at(-1);

  await returning.goto(`${app}/login`);
  await requestLink(returning, email);
  const pending = await mailLink(mail, app, email, signup.id);
  const marked = await admin.rpc("begin_account_deletion", { p_user_id: owner });
  assert.ifError(marked.error);
  assert.equal(marked.data, 1);
  const { rows: [revoked] } = await db.query(`select
    (select count(*)::int from better_auth.session where "userId" = $1) sessions,
    (select count(*)::int from better_auth.verification
      where identifier like 'magic-link:%' and value::jsonb->>'email' = $2) links`, [subject, email]);
  assert.deepEqual(revoked, { sessions: 0, links: 0 });
  await redeem(returning, pending.link, "/login?next=%2Fupload&error=link");
  await assertGuest(returning);
  await page.goto(`${app}/upload`);
  await assertGuest(page);
  const bytes = await page.request.put(`${app}/api/upload/${mediaId}`, {
    headers: { "Content-Type": "image/jpeg", Origin: app }, data: readFileSync(PHOTO), maxRedirects: 0,
  });
  assert.equal(bytes.status(), 401);
  assert.equal((await page.request.get(`${app}/api/media/${mediaId}`, { maxRedirects: 0 })).status(), 404);

  assert.deepEqual(await deleteAccountAndMedia(admin, owner), { mediaRows: 1, filesRemoved: 2, userDeleted: true });
  assert.deepEqual(await deleteAccountAndMedia(admin, owner), { mediaRows: 0, filesRemoved: 0, userDeleted: false });
  const { rows: [removed] } = await db.query(`select
    exists (select 1 from better_auth."user" where id = $1) better,
    exists (select 1 from beachhero_private.accounts where id = $2) canonical,
    exists (select 1 from public.profiles where id = $2) profile`, [subject, owner]);
  assert.deepEqual(removed, { better: false, canonical: false, profile: false });
});

test("HERO-1: SDK password attempts and email/Settings delivery obey durable account-neutral limits", { timeout: 70_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const email = `limited-${randomUUID()}@example.test`;
  const password = `Fixture1-${randomUUID()}`;
  const wrong = `Incorrect9-${randomUUID()}`;
  const browser = await launchTestBrowser(t);
  const owner = await newMobilePage(browser, VIEWPORT);
  const visitor = await newMobilePage(browser, VIEWPORT);
  await owner.goto(`${app}/login?next=%2Fsettings`);
  const notice = await requestLink(owner, email);
  const initial = await mailLink(mail, app, email);
  await redeem(owner, initial.link, "/settings");
  await requestSettingsProof(owner);
  let latest = await mailLink(mail, app, email, initial.id);
  await redeem(owner, latest.link, "/settings");
  await fillPassword(owner, password, "Enable password sign-in");
  await owner.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();

  for (let index = 0; index < 4; index++) {
    await visitor.goto(`${app}/login`);
    assert.equal(await requestLink(visitor, email), notice);
    latest = await mailLink(mail, app, email, latest.id);
  }
  await visitor.goto(`${app}/login`);
  assert.equal(await requestLink(visitor, email), notice);
  await owner.reload();
  await requestSettingsProof(owner);
  const search = new URL("/api/v1/search", mail);
  search.searchParams.set("query", `to:${email}`);
  const messages = await (await pinnedFetch(mail)(search)).json() as { messages: { ID: string }[] };
  assert.equal(messages.messages.length, 6);
  assert.equal(messages.messages[0]?.ID, latest.id);

  for (let index = 0; index < 6; index++) {
    await visitor.goto(`${app}/login`);
    await passwordSignIn(visitor, email, wrong, true);
  }
  await visitor.goto(`${app}/login`);
  await passwordSignIn(visitor, email, password, true);
  await assertGuest(visitor);
  await owner.reload();
  await owner.getByRole("heading", { name: "Settings" }).waitFor();

  const db = fixtureDb();
  t.after(() => db.end());
  const { rows } = await db.query(`select split_part(bucket, ':', 1) kind,
    count(distinct split_part(bucket, ':', 3))::int clients
    from better_auth.auth_budget
    where split_part(bucket, ':', 2) = 'client' group by 1 order by 1`);
  assert.deepEqual(rows, [{ kind: "mail", clients: 1 }, { kind: "password", clients: 1 }]);
});

test("HERO-1: 20-second uploads and saved drafts use the stored clip limit", { timeout: 90_000, skip: !fixtureMediaTools }, async (t) => {
  const app = localUrl("APP_URL");
  const { admin } = fixtureClients(localUrl("NEXT_PUBLIC_SUPABASE_URL"));
  const db = fixtureDb();
  t.after(() => db.end());
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-browser-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const exact = clipFixture(directory, { name: "exact", ext: "mp4", seconds: 20, audioSeconds: 20 });
  const over = clipFixture(directory, { name: "over", ext: "mp4", seconds: 20.04 });
  const webm = clipFixture(directory, { name: "exact", ext: "webm", seconds: 20, recorder: true });
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const sessions = await createBetterAuthSessionFixture(app, createFixtureSql(process.env.SUPABASE_DB_URL ?? ""));
  t.after(() => sessions.close());
  const email = `clip-limit-${randomUUID()}@example.test`;
  const account = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(account.error);
  assert.ok(account.data.user);
  const owner = account.data.user.id;
  t.after(() => deleteAccountAndMedia(admin, owner));
  const cookies = await sessions.browserCookies(owner, email);
  await page.context().addCookies(cookies).catch(() => {
    throw new Error("Could not install the synthetic photographer session.");
  });
  await page.goto(`${app}/upload`);
  await page.waitForURL(`${app}/upload`);

  const file = page.getByLabel("Photo or short clip");
  await file.setInputFiles(over);
  await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption("pavones");
  await page.getByLabel("Date you shot it", { exact: true }).fill("2000-03-04");
  const limitMessage = "Clips must be 20 seconds or shorter.";
  await page.getByRole("button", { name: "Upload and publish" }).tap();
  await page.getByRole("status").getByText(limitMessage, { exact: true }).waitFor();
  assert.deepEqual((await db.query("select id from public.media where owner_id = $1 and status = 'published'", [owner])).rows, []);

  await file.setInputFiles(exact);
  await page.getByLabel("Caption (optional)").fill("Exact browser upload");
  await page.getByRole("button", { name: "Upload and publish" }).tap();
  await page.getByRole("status").getByText("Published.", { exact: false }).waitFor();

  async function savedDraft(caption: string, type: string, ext: string, bytes: Buffer) {
    const id = randomUUID();
    await db.query(`insert into public.media (id,owner_id,beach_id,captured_on,kind,content_type,storage_path,caption)
      values ($1,$2,'pavones','2000-03-04','clip',$3,$4,$5)`, [id, owner, type, `${owner}/${id}.${ext}`, caption]);
    const uploaded = await page.request.put(`${app}/api/upload/${id}`, {
      headers: { "Content-Type": type, Origin: app }, data: bytes,
    });
    assert.equal(uploaded.status(), 204);
    return id;
  }
  const longDraft = await savedDraft("Saved long draft", "video/mp4", "mp4", readFileSync(over));
  await page.goto(`${app}/media/${longDraft}`);
  await page.getByText("Not published yet. Visible to the owner and BeachHero moderators.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Shaka", exact: true }).count(), 0);
  const brokenDraft = await savedDraft("Saved unreadable draft", "video/mp4", "mp4", Buffer.from("Synthetic unreadable clip"));
  await savedDraft("Saved exact WebM", "video/webm", "webm", readFileSync(webm));
  async function publishSaved(caption: string) {
    await page.goto(`${app}/me`);
    const captures = page.getByRole("list", { name: "Your captures" });
    await captures.getByRole("listitem").filter({ hasText: caption }).getByRole("button", { name: "Publish" }).tap();
  }
  await publishSaved("Saved long draft");
  await page.getByRole("alert").getByText(limitMessage, { exact: true }).waitFor();
  await publishSaved("Saved unreadable draft");
  await page.getByRole("alert").getByText("Could not read the clip. Choose a readable MP4, WebM or MOV.").waitFor();
  await publishSaved("Saved exact WebM");
  await page.getByRole("heading", { name: "Saved exact WebM" }).waitFor();
  assert.deepEqual((await db.query("select distinct status from public.media where id in ($1, $2)", [longDraft, brokenDraft])).rows,
    [{ status: "draft" }]);
});
