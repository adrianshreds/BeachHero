import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { Page, Route } from "playwright";
import {
  assertDecodedFixturePhoto, assertGuest, assertNoOverflow, launchTestBrowser, localUrl, newMobilePage, searchForm,
} from "./lib/browser-harness.mts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";
import { clipFixture, fixtureMediaTools } from "./lib/clip-duration-media.mts";
import { mailLink, redeem, requestLink, typeCode } from "./lib/browser-email-auth.mts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";

// One disposable stack (plain Postgres, local files, the built app, a local inbox) for the whole file.
let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const accountFor = (email: string) => fx.sql(`select i.account_id from beachhero_private.better_auth_identities i
  join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
// Accounts that sign up through the page are removed, with their files, when the test ends.
function forget(t: TestContext, ...emails: string[]) {
  t.after(async () => {
    for (const email of emails) {
      const id = accountFor(email);
      if (id) await fx.cleanup(id);
    }
  });
}

const VIEWPORT = { width: 375, height: 844 };
const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const CLIP = fileURLToPath(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const PASSWORD_ERROR = "Could not sign in with that email and password. Use an email code to sign in.";
const NOTICE = /^We sent a code to your email\./;
const PROXY_HEADERS = { "x-forwarded-host": "0.0.0.0:3000", "x-forwarded-proto": "http" };

/** Opens the header's Account menu (My uploads, Settings, Reports for moderators, Sign out). */
async function openAccount(page: Page) {
  const button = page.getByRole("banner").getByRole("button", { name: "Account menu", exact: true });
  if (await button.getAttribute("aria-expanded") !== "true") await button.tap();
  return page.locator(`[id="${await button.getAttribute("aria-controls")}"]`);
}

async function signOut(page: Page) {
  await (await openAccount(page)).getByRole("button", { name: "Sign out" }).tap();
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
  const form = page.getByRole("form", { name: "Confirm your email" });
  await form.getByRole("button", { name: "Email me a code" }).tap();
  await page.locator("#code-notice").filter({ hasText: NOTICE }).waitFor();
}

async function fillPassword(page: Page, value: string, button: string) {
  const form = page.getByRole("form", { name: "Set a password" });
  await form.getByLabel("New password", { exact: true }).fill(value);
  await form.getByLabel("Confirm password", { exact: true }).fill(value);
  await form.getByRole("button", { name: button }).tap();
}

// The header's one Sign in door returns to the page it was chosen on.
async function followContextSignIn(page: Page, app: string, destination: string) {
  await page.goto(app + destination);
  const door = page.getByRole("banner").getByRole("link", { name: "BeachHero account sign in", exact: true });
  const href = await door.getAttribute("href");
  assert.ok(href);
  assert.equal(new URL(href, app).searchParams.get("next"), destination);
  await door.click();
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

async function verifyShakaRefresh(page: Page, guest: Page, capture: string, control: Account) {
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
  const db = fx.operator;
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
    const controlRead = await fx.as(control).rpc("capture_shakas", { p_media_id: mediaId });
    assert.equal(controlRead.error, null);
    assert.deepEqual([controlRead.data].flat(), [{ shaka_count: 1, viewer_has_shaka: false }]);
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
    await setFault(null);
  }
}

test("HERO-1/2/6: local Better Auth signup and contextual return, Shakas and Settings-only passwords", { timeout: 100_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = fx.inbox;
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
  // A link opened outside the browser that asked for it (no intent cookie) is told so, whatever its token is: the
  // answer needs no database lookup, so it reveals nothing about the token. A malformed link is just invalid.
  for (const token of ["not-a-real-token", "x".repeat(40)]) {
    const stray = await fetch(`${app}/auth/callback?token=${token}&browser=forged`, { redirect: "manual", headers: PROXY_HEADERS });
    assert.equal(stray.headers.get("location"), "/login?next=%2Fupload&error=browser");
  }
  const tooLong = await fetch(`${app}/auth/callback?token=${"x".repeat(129)}&browser=forged`, { redirect: "manual", headers: PROXY_HEADERS });
  assert.equal(tooLong.headers.get("location"), "/login?next=%2Fupload&error=link");

  forget(t, email);
  const { mediaId, owner } = await publishedDownloadFixture(t);
  const publicCapture = `/media/${mediaId}`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await followContextSignIn(page, app, publicCapture);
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
  // The link opened elsewhere (a mail app, another device): no intent cookie, so the person is told where to open it.
  await redeem(guest, first.link, "/login?next=%2Fupload&error=browser");
  await guest.getByRole("alert").filter({ hasText: "This sign-in link needs the original browser." }).waitFor();
  const logged = fx.app.logTail();
  assert.match(logged, /\[auth\] sign-in link refused: no-cookie ua=\S+/, "the refusal is logged with a reason and a browser family");
  assert.equal(logged.includes(first.link.searchParams.get("token")!), false, "the log never holds the token");
  assert.equal(logged.includes(email), false, "or the email address");
  const originalIntent = (await page.context().cookies()).find((cookie) => cookie.name === "bh-link-intent");
  assert.ok(originalIntent, "The initiating browser has a link intent");
  // A cookie from another request with this link's token: not this browser's link either, and the token is not used up.
  const forged = new URL(first.link);
  forged.searchParams.set("browser", "forged-proof");
  const mismatch = await fetch(`${app}${forged.pathname}${forged.search}`, {
    redirect: "manual", headers: { ...PROXY_HEADERS, cookie: `bh-link-intent=${originalIntent.value}` },
  });
  assert.equal(mismatch.headers.get("location"), "/login?next=%2Fupload&error=browser");
  await redeem(page, first.link, publicCapture);
  await page.getByRole("link", { name: "Download photo", exact: true }).waitFor();
  await verifyShaka(page, guest, app + publicCapture);
  await page.setViewportSize(VIEWPORT);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Publish", exact: true }).tap();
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
  await verifyShakaRefresh(page, guest, app + clipDetail, owner);
  await page.setViewportSize(VIEWPORT);

  await signOut(page);
  await page.context().addCookies([originalIntent]);
  // The right browser, but the link was already used: that is "expired or invalid".
  await redeem(page, first.link, "/login?next=%2Fupload&error=link");
  await page.getByRole("alert").filter({ hasText: "This link has expired or was already used." }).waitFor();
  await assertGuest(page);
  await page.goto(`${app}/login`);
  await passwordSignIn(page, email, password, true);
  await passwordSignIn(page, `unknown-${id}@example.test`, password, true);

  const filtered = "/gallery?beach=pavones&date=2000-03-02";
  await page.setViewportSize({ width: 320, height: 568 });
  await followContextSignIn(page, app, filtered);
  assert.equal(await requestLink(page, email), notice);
  const returning = await mailLink(mail, app, email, first.id);
  await redeem(page, returning.link, filtered);
  const results = page.getByRole("list", { name: "Published media" });
  await results.locator(`a[href="${publicCapture}"]`).waitFor();
  await page.setViewportSize(VIEWPORT);
  await (await openAccount(page)).getByRole("link", { name: "Settings", exact: true }).tap();
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  // Signing in by email already confirmed the mailbox: one code, not two. The password form is open right away.
  await page.getByRole("form", { name: "Set a password" }).waitFor();
  await fillPassword(page, "passwordpassword", "Enable password sign-in");
  await page.getByRole("alert").filter({ hasText: /too easy to guess/ }).waitFor();
  await fillPassword(page, `${email.split("@")[0]}-9x`, "Enable password sign-in");
  await page.getByRole("alert").filter({ hasText: /first part of your email/ }).waitFor();
  await assertNoOverflow(page);
  await fillPassword(page, password, "Enable password sign-in");
  await page.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();

  await signOut(page);
  await page.goto(`${app}/login?next=%2Fsettings`);
  await passwordSignIn(page, email, password);
  await page.waitForURL((url) => url.pathname === "/settings");
  await requestSettingsProof(page);
  // A session made with a password has not confirmed the mailbox: the code from the email is typed here.
  const change = await mailLink(mail, app, email, returning.id);
  await typeCode(page, change.code, "/settings?email=confirmed");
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
  const owner = await fx.account("download-owner");
  t.after(() => fx.cleanup(owner));
  const marker = "synthetic-private-location-marker";
  const original = await sharp(readFileSync(PHOTO)).withExif({
    IFD0: { Artist: marker }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "9/1 30/1 0/1" },
  }).jpeg().toBuffer();
  assert.equal(original.includes(marker), true);
  const published = await fx.published(owner, { beach: "pavones", capturedOn: "2000-03-02", kind: "photo", bytes: original, contentType: "image/jpeg" });
  // The public copy the server made, straight from the file store.
  const object = fx.sql("select object_id from beachhero_private.media_renditions where media_id = :'id';", { id: published.id });
  assert.match(object, /^[0-9a-f-]{36}$/);
  const bytes = readFileSync(join(fx.stack.mediaRoot, "renditions", object.slice(0, 2), object));
  return { mediaId: published.id, bytes, owner, marker };
}

async function assertLandingAccountLinks(page: Page, moderator: boolean) {
  const masthead = page.getByRole("banner");
  assert.equal(await masthead.count(), 1);
  for (const viewport of [{ width: 320, height: 568 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    const publish = masthead.getByRole("link", { name: "Publish", exact: true });
    await publish.waitFor();
    assert.equal(await publish.getAttribute("href"), "/upload");
    const menu = await openAccount(page);
    for (const [name, href] of [["My uploads", "/me"], ["Settings", "/settings"]]) {
      const link = menu.getByRole("link", { name, exact: true });
      await link.waitFor();
      assert.equal(await link.getAttribute("href"), href);
    }
    const reports = menu.getByRole("link", { name: "Reports", exact: true });
    if (moderator) {
      await reports.waitFor();
      assert.equal(await reports.getAttribute("href"), "/mod");
    } else {
      assert.equal(await reports.count(), 0);
    }
    await assertNoOverflow(page);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
  }
}

test("HERO-2: one BeachHero account can download, publish, and sign out", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = fx.inbox;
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
  forget(t, email);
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
  await page.getByRole("banner").getByRole("link", { name: "Publish", exact: true }).tap();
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
  await (await openAccount(page)).getByRole("button", { name: "Sign out", exact: true }).tap();
  await page.getByRole("link", { name: "BeachHero account sign in", exact: true }).waitFor();
  await page.goto(app + detail);
  await page.getByRole("link", { name: "Sign in to download" }).waitFor();
  assert.equal((await page.request.get(app + downloadPath, { maxRedirects: 0 })).status(), 303);
  await page.goto(app + "/upload");
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
});

test("HERO-1: an expired email link leaves the visitor signed out", async (t) => {
  const app = localUrl("APP_URL");
  const mail = fx.inbox;
  const email = `expired-${randomUUID()}@example.test`;
  const authDb = fx.operator;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);

  await page.goto(`${app}/login`);
  await requestLink(page, email);
  const { link } = await mailLink(mail, app, email);
  const expired = await authDb.query(`update better_auth.verification
    set "expiresAt" = now() - interval '1 minute'
    where identifier like 'magic-link:%' and value::jsonb->>'email' = $1`, [email]);
  assert.equal(expired.rowCount, 1);
  // The code is stored beside the link and ends with it: an expired row is refused too, so it is not the
  // verification row alone that keeps the link from working.
  assert.equal((await authDb.query(`update better_auth.sign_in_code set expires_at = now() - interval '1 minute'`)).rowCount! >= 1, true);
  await redeem(page, link, "/login?next=%2Fupload&error=link");
  await page.getByRole("alert").filter({ hasText: "This link has expired or was already used." }).waitFor();
  await assertGuest(page);
});

test("HERO-1: an email link signs the existing account back in, with its private draft and moderator rights", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = fx.inbox;
  const db = fx.operator;
  const subject = randomUUID();
  // The account exists first, with a private draft and moderator rights.
  const owner = await fx.account("legacy", { moderator: true });
  const caption = `Synthetic prior owner draft ${subject}`;
  const draft = await fx.draft(owner, { beach: "pavones", capturedOn: "2000-03-02", kind: "photo", caption });
  const email = owner.email;
  const otherEmail = `other-${subject}@example.test`;
  forget(t, otherEmail);
  t.after(() => fx.cleanup(owner));

  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const other = await newMobilePage(browser, VIEWPORT);
  await other.goto(`${app}/login`);
  await requestLink(other, otherEmail);
  await redeem(other, (await mailLink(mail, app, otherEmail)).link, "/upload");
  assert.equal((await other.request.get(`${app}/api/media/${draft.id}`, { maxRedirects: 0 })).status(), 404);

  // The emailed link goes straight to the owner's own pages: the same account, not a new one.
  await page.goto(`${app}/login?next=%2Fme`);
  await requestLink(page, email);
  const first = await mailLink(mail, app, email);
  await redeem(page, first.link, "/me");
  await page.getByText(caption, { exact: true }).waitFor();
  const file = await page.request.get(`${app}/api/media/${draft.id}`, { maxRedirects: 0 });
  assert.equal(file.status(), 200);
  assert.deepEqual(await file.body(), readFileSync(PHOTO));
  const persisted = await db.query("select owner_id, storage_path from public.media where id = $1", [draft.id]);
  assert.deepEqual(persisted.rows, [{ owner_id: owner.id, storage_path: draft.path }]);
  assert.equal(accountFor(email), owner.id, "The link signed in the existing account");
  await page.goto(`${app}/mod`);
  await page.getByRole("heading", { name: "Open reports", exact: true }).waitFor();
  assert.equal(await page.getByText("Only moderators can review reports.").count(), 0);

  await page.goto(app);
  await assertLandingAccountLinks(page, true);
  await (await openAccount(page)).getByRole("link", { name: "Reports", exact: true }).click();
  await page.getByRole("heading", { name: "Open reports", exact: true }).waitFor();
  await signOut(page);
  await page.goto(`${app}/login?next=%2Fme`);
  await requestLink(page, email);
  await redeem(page, (await mailLink(mail, app, email, first.id)).link, "/me");
  await page.getByText(caption, { exact: true }).waitFor();

  // Stop deliberately between beginning and finishing to exercise a retry with the session and file still present.
  const started = await db.query<{ begin_account_deletion: number }>("select public.begin_account_deletion($1)", [owner.id]);
  assert.equal(started.rows[0].begin_account_deletion, 1);
  await page.goto(`${app}/me`);
  await assertGuest(page);
  assert.equal((await page.request.get(`${app}/api/media/${draft.id}`, { maxRedirects: 0 })).status(), 404);
  await assert.rejects(db.query("select public.finish_canonical_account_deletion($1) as done", [owner.id]),
    { code: "55000" }, "Finishing early is refused while the account still has identities or media");

  const finished = await deleteAccountAndMedia(fx.operator, fx.store, owner.id);
  assert.deepEqual(finished, { mediaRows: 1, filesRemoved: 1, accountDeleted: true });
  assert.deepEqual(await deleteAccountAndMedia(fx.operator, fx.store, owner.id), { mediaRows: 0, filesRemoved: 0, accountDeleted: false });
  const identities = await db.query(`select
    exists (select 1 from better_auth."user" where id = $2) better,
    exists (select 1 from beachhero_private.better_auth_identities where account_id = $1) mapping,
    exists (select 1 from beachhero_private.deleted_accounts where id = $1) tombstone`, [owner.id, owner.subject]);
  assert.deepEqual(identities.rows, [{ better: false, mapping: false, tombstone: true }]);
});

test("HERO-1: a Better Auth-only account is revoked at deletion start and cleans up on retry", { timeout: 45_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = fx.inbox;
  const db = fx.operator;
  const email = `deletion-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const returning = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login`);
  await requestLink(page, email);
  const signup = await mailLink(mail, app, email);
  await redeem(page, signup.link, "/upload");

  const { rows: [{ subject, account_id: owner }] } = await db.query(
    `select i.subject, i.account_id from beachhero_private.better_auth_identities i
       join better_auth."user" u on u.id = i.subject where u.email = $1`, [email],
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
  const marked = await db.query<{ begin_account_deletion: number }>("select public.begin_account_deletion($1)", [owner]);
  assert.equal(marked.rows[0].begin_account_deletion, 1);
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

  assert.deepEqual(await deleteAccountAndMedia(fx.operator, fx.store, owner), { mediaRows: 1, filesRemoved: 2, accountDeleted: true });
  assert.deepEqual(await deleteAccountAndMedia(fx.operator, fx.store, owner), { mediaRows: 0, filesRemoved: 0, accountDeleted: false });
  const { rows: [removed] } = await db.query(`select
    exists (select 1 from better_auth."user" where id = $1) better,
    exists (select 1 from beachhero_private.accounts where id = $2) canonical,
    exists (select 1 from public.profiles where id = $2) profile`, [subject, owner]);
  assert.deepEqual(removed, { better: false, canonical: false, profile: false });
});

// The per-address limits count in fixed 15-minute windows (auth-budget.ts: floor(now / 15 min)). A test that
// counts "6 then refused" must run inside one window: started 4 s before a boundary, the count starts again at
// the boundary and a 7th email goes out (main's CI run 47777045850 ended at 08:15:03). So the test waits for the
// next window when less than a minute of the current one is left. It never waits more than that minute.
async function clearOfBudgetWindowEdge(margin = 60_000) {
  const window = 15 * 60_000;
  const left = window - (Date.now() % window);
  if (left < margin) await new Promise((resolve) => setTimeout(resolve, left + 1_000));
}

test("HERO-1: SDK password attempts and email/Settings delivery obey durable account-neutral limits", { timeout: 130_000 }, async (t) => {
  await clearOfBudgetWindowEdge();
  const app = localUrl("APP_URL");
  const mail = fx.inbox;
  const email = `limited-${randomUUID()}@example.test`;
  forget(t, email);
  const password = `Fixture1-${randomUUID()}`;
  const wrong = `Incorrect9-${randomUUID()}`;
  const browser = await launchTestBrowser(t);
  const owner = await newMobilePage(browser, VIEWPORT);
  const visitor = await newMobilePage(browser, VIEWPORT);
  await owner.goto(`${app}/login?next=%2Fsettings`);
  const notice = await requestLink(owner, email);
  const initial = await mailLink(mail, app, email);
  await redeem(owner, initial.link, "/settings");
  let latest = initial;
  await fillPassword(owner, password, "Enable password sign-in");
  await owner.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();

  for (let index = 0; index < 5; index++) {
    await visitor.goto(`${app}/login`);
    assert.equal(await requestLink(visitor, email), notice);
    latest = await mailLink(mail, app, email, latest.id);
  }
  await visitor.goto(`${app}/login`);
  assert.equal(await requestLink(visitor, email), notice);
  await owner.reload();
  await requestSettingsProof(owner);
  const received = mail.to(email);
  assert.equal(received.length, 6);
  assert.equal(String(received.length - 1), latest.id, "The newest message is the one the last link request produced");

  for (let index = 0; index < 6; index++) {
    await visitor.goto(`${app}/login`);
    await passwordSignIn(visitor, email, wrong, true);
  }
  await visitor.goto(`${app}/login`);
  await passwordSignIn(visitor, email, password, true);
  await assertGuest(visitor);
  await owner.reload();
  await owner.getByRole("heading", { name: "Settings" }).waitFor();

  const { rows } = await fx.operator.query(`select split_part(bucket, ':', 1) kind,
    count(distinct split_part(bucket, ':', 3))::int clients
    from better_auth.auth_budget
    where split_part(bucket, ':', 2) = 'client' group by 1 order by 1`);
  assert.deepEqual(rows, [{ kind: "mail", clients: 1 }, { kind: "password", clients: 1 }]);
});

test("HERO-1: 20-second uploads and saved drafts use the stored clip limit", { timeout: 90_000, skip: !fixtureMediaTools }, async (t) => {
  const app = localUrl("APP_URL");
  const db = fx.operator;
  const directory = await mkdtemp(join(tmpdir(), "beachhero-clip-browser-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const exact = clipFixture(directory, { name: "exact", ext: "mp4", seconds: 20, audioSeconds: 20 });
  const over = clipFixture(directory, { name: "over", ext: "mp4", seconds: 20.04 });
  const webm = clipFixture(directory, { name: "exact", ext: "webm", seconds: 20, recorder: true });
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const account = await fx.account("clip-limit");
  const owner = account.id;
  t.after(() => fx.cleanup(account));
  await page.context().addCookies(fx.cookies(account)).catch(() => {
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
  // HERO-26: a problem with the chosen file is said beside the file field, which it describes, not under Publish.
  await page.locator("#upload-error[role=alert]").getByText(limitMessage, { exact: true }).waitFor();
  assert.equal(await file.getAttribute("aria-describedby"), "upload-error");
  assert.equal(await page.getByRole("status").getByText(limitMessage, { exact: true }).count(), 0);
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

test("HERO-1: when the server cannot be reached the upload form recovers, keeps the file and retries", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const account = await fx.account("unreachable");
  t.after(() => fx.cleanup(account));
  await page.context().addCookies(fx.cookies(account));
  await page.goto(`${app}/upload`);

  // One submit makes three requests: a POST to /upload that saves the draft, a PUT to /api/upload/<id>
  // with the bytes, and a second POST to /upload that publishes. Each can be made to fail on its own.
  const unreachable = "Could not reach BeachHero. Check your connection and try again. Your file is still selected.";
  const fail = { draft: false, upload: false, publish: false };
  let posts = 0;
  await page.route((url) => url.pathname === "/upload" || url.pathname.startsWith("/api/upload/"), async (route) => {
    const method = route.request().method();
    if (method === "POST") {
      const which = ++posts === 1 ? "draft" : "publish";
      if (fail[which]) return route.abort("connectionrefused");
    }
    if (method === "PUT" && fail.upload) return route.abort("connectionrefused");
    return route.continue();
  });

  const file = page.getByLabel("Photo or short clip", { exact: true });
  await file.setInputFiles(PHOTO);
  await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption("pavones");
  await page.getByLabel("Date you shot it", { exact: true }).fill("2000-03-02");
  const status = page.getByRole("status");
  const submit = page.getByRole("button", { name: /^(Upload and publish|Try again)$/ });
  const chosen = () => file.evaluate((input: HTMLInputElement) => input.files?.[0]?.name ?? null);
  async function recovered(message: string) {
    await status.getByText(message, { exact: true }).waitFor({ timeout: 15_000 });
    assert.equal(await file.isDisabled(), false, "the file control is usable again");
    assert.equal(await submit.isDisabled(), false, "the button is usable again");
    assert.equal(await submit.textContent(), "Try again", "the button offers a retry");
    assert.equal(await chosen(), "synthetic-photo.jpg", "the chosen file is kept");
    assert.equal(await page.getByText("Saving details", { exact: false }).count(), 0, "no spinner is left behind");
  }

  const attempt = async () => { posts = 0; await submit.tap(); };
  // 1. Saving the draft fails.
  fail.draft = true;
  await attempt();
  await recovered(unreachable);
  // 2. The details are saved but the connection drops during the upload.
  fail.draft = false; fail.upload = true;
  await attempt();
  await recovered("Upload failed. Check your connection and try again.");
  // 3. The upload completes, then publishing cannot reach the server. The draft is safe.
  fail.upload = false; fail.publish = true;
  await attempt();
  await recovered(unreachable);
  assert.equal((await fx.operator.query("select count(*)::int as n from public.media where owner_id = $1 and status = 'draft'", [account.id])).rows[0].n, 1,
    "one draft, never duplicated by the retries");
  // 4. The server is back: the same click finishes the job.
  fail.publish = false;
  await attempt();
  await status.getByText("Published.", { exact: false }).waitFor({ timeout: 20_000 });
  assert.equal((await fx.operator.query("select count(*)::int as n from public.media where owner_id = $1", [account.id])).rows[0].n, 1);
});

// HERO-19 (QA sweep on main 3d6d330): the owner corrects beach, date and caption after a failed transfer and presses
// Try again. The retry reuses the draft the first attempt saved, so the corrected details must reach that draft.
const PHONE = { width: 390, height: 844 };
const TABLET = { width: 768, height: 1024 };
const FIRST = { beach: "pavones", date: "2025-11-20", caption: "First attempt" };
const CORRECTED = { beach: "dominical", date: "2025-11-21", caption: "Corrected retry" };

async function fillUpload(page: Page, details: { beach: string; date: string; caption: string }) {
  await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption(details.beach);
  await page.getByLabel("Date you shot it", { exact: true }).fill(details.date);
  await page.getByLabel("Caption (optional)", { exact: true }).fill(details.caption);
}

async function ownedDetails(owner: string) {
  return (await fx.operator.query(
    `select m.id, m.beach_id, to_char(m.captured_on, 'YYYY-MM-DD') as captured_on, m.caption, m.status,
            exists (select 1 from storage.objects o where o.bucket_id = 'media' and o.name = m.storage_path
                    and o.archived_at is null) as stored
       from public.media m where m.owner_id = $1`, [owner])).rows;
}

// Signed out, through the search form: the capture is listed only under the beach and date it was published with.
async function guestFinds(page: Page, beach: string, date: string, caption: string, listed: boolean) {
  const app = localUrl("APP_URL");
  await page.goto(`${app}/gallery`);
  await assertGuest(page);
  const form = searchForm(page);
  await form.beach.selectOption(beach);
  await form.date.fill(date);
  await form.submit.tap();
  await page.waitForURL((url) => url.pathname === "/gallery" && url.searchParams.get("beach") === beach && url.searchParams.get("date") === date);
  const main = page.getByRole("main");
  const card = main.getByRole("list", { name: "Published media" }).getByRole("link", { name: `View footage: ${caption} (photo)`, exact: true });
  if (listed) {
    await card.waitFor();
    await card.tap();
    await main.getByRole("heading", { name: caption, exact: true }).waitFor();
    await assertGuest(page);
  } else {
    await main.getByText("No captures from this beach on that date.", { exact: false }).waitFor();
    assert.equal(await card.count(), 0, `${caption} must not be listed under ${beach} on ${date}`);
  }
  await assertNoOverflow(page);
}

test("HERO-19: a retry after a failed transfer publishes the corrected beach, date and caption", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, PHONE);
  const account = await fx.account("retry-details");
  t.after(() => fx.cleanup(account));
  await page.context().addCookies(fx.cookies(account));
  await page.goto(`${app}/upload`);

  // The first attempt saves the draft, then the file transfer is cut off.
  let failUpload = true;
  await page.route((url) => url.pathname.startsWith("/api/upload/"), (route) =>
    route.request().method() === "PUT" && failUpload ? route.abort("connectionrefused") : route.continue());
  const file = page.getByLabel("Photo or short clip", { exact: true });
  const status = page.getByRole("status");
  const submit = page.getByRole("button", { name: /^(Upload and publish|Try again)$/ });
  await file.setInputFiles(PHOTO);
  await fillUpload(page, FIRST);
  await submit.tap();
  await status.getByText("Upload failed. Check your connection and try again.", { exact: true }).waitFor({ timeout: 15_000 });
  const [draft] = await ownedDetails(account.id);
  const { id: draftId, ...saved } = draft;
  assert.deepEqual(saved, { beach_id: FIRST.beach, captured_on: FIRST.date, caption: FIRST.caption, status: "draft", stored: false });

  // The owner corrects all three details and retries the same file.
  await fillUpload(page, CORRECTED);
  failUpload = false;
  assert.equal(await submit.textContent(), "Try again");
  await submit.tap();
  await status.getByText("Published.", { exact: false }).waitFor({ timeout: 20_000 });
  assert.deepEqual(await ownedDetails(account.id), [
    { id: draftId, beach_id: CORRECTED.beach, captured_on: CORRECTED.date, caption: CORRECTED.caption, status: "published", stored: true },
  ], "one item, the same draft, with the corrected details and its stored original");

  // Signed-out discovery on a phone and a tablet: found under the corrected beach and date, not the first ones.
  for (const viewport of [PHONE, TABLET]) {
    const guest = await newMobilePage(browser, viewport);
    await fakeGoogle(guest);
    await guestFinds(guest, CORRECTED.beach, CORRECTED.date, CORRECTED.caption, true);
    await guestFinds(guest, FIRST.beach, FIRST.date, FIRST.caption, false);
    await guestFinds(guest, FIRST.beach, FIRST.date, CORRECTED.caption, false);
    await guest.close();
  }
});

test("HERO-19: a retry after publication went through keeps the published details and says so", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, PHONE);
  const account = await fx.account("retry-published");
  t.after(() => fx.cleanup(account));
  await page.context().addCookies(fx.cookies(account));
  await page.goto(`${app}/upload`);

  // The publish request reaches the server and succeeds, but its answer is lost on the way back.
  let posts = 0;
  let loseAnswer = true;
  await page.route((url) => url.pathname === "/upload", async (route) => {
    if (route.request().method() !== "POST" || ++posts !== 2 || !loseAnswer) return route.continue();
    await route.fetch();
    return route.abort("connectionreset");
  });
  const status = page.getByRole("status");
  const submit = page.getByRole("button", { name: /^(Upload and publish|Try again)$/ });
  // Its own beach dates, so the gallery checks of the test above stay independent of this one.
  const first = { beach: "pavones", date: "2025-11-18", caption: "Published first" };
  const late = { beach: "dominical", date: "2025-11-19", caption: "Edited too late" };
  await page.getByLabel("Photo or short clip", { exact: true }).setInputFiles(PHOTO);
  await fillUpload(page, first);
  await submit.tap();
  await status.getByText("Could not reach BeachHero. Check your connection and try again. Your file is still selected.", { exact: true })
    .waitFor({ timeout: 20_000 });
  const [published] = await ownedDetails(account.id);
  assert.equal(published.status, "published");

  // Edits made now cannot move a capture that is already public: the owner is told to check it instead.
  loseAnswer = false;
  await fillUpload(page, late);
  await submit.tap();
  const notice = status.getByText("Already published with the beach, date and caption saved before your changes. Open it to check them.", { exact: false });
  await notice.waitFor({ timeout: 20_000 });
  assert.equal(await status.getByRole("link", { name: "View it" }).getAttribute("href"), `/media/${published.id}`);
  assert.deepEqual(await ownedDetails(account.id), [
    { id: published.id, beach_id: first.beach, captured_on: first.date, caption: first.caption, status: "published", stored: true },
  ]);
});
