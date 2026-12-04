import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createClient } from "@supabase/supabase-js";
import type { ElementHandle, Locator, Page } from "playwright";
import { storagePathFor } from "../src/lib/media/rules.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { pinnedFetch } from "../src/lib/loopback-policy.ts";
import { verifyClipFixture } from "./lib/verified-clip-fixture.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";
import {
  assertDecodedFixturePhoto,
  assertGuest,
  assertNoOverflow,
  launchTestBrowser,
  localUrl,
  newMobilePage,
  searchForm,
} from "./lib/browser-harness.mts";

const BEACH = { name: "Pavones", id: "pavones" };
const OTHER_BEACH = { name: "Tamarindo", id: "tamarindo" };
const DATE = "2000-02-29";
const OTHER_DATE = "2000-03-01";
const INVALID_DATE = "1999-12-31";
const VIEWPORT = { width: 390, height: 844 };

async function publishFixtures(t: TestContext, supabaseUrl: string) {
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(publicKey && serviceKey, "A local Supabase anon/publishable key and service-role key are required");
  const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(supabaseUrl) } };
  const admin = createClient(supabaseUrl, serviceKey, options);
  const publisher = createClient(supabaseUrl, publicKey, options);
  const run = randomUUID();
  const email = `hero-2-${run}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user, "Creating the fixture photographer must return a user");
  const ownerId = data.user.id;
  t.after(async () => {
    try {
      await deleteAccountAndMedia(admin, ownerId);
    } catch (cause) {
      throw new Error(`Cleanup failed for synthetic fixture user ${ownerId}`, { cause });
    }
  });
  await signInFixtureByEmail(admin, publisher, email);

  const captions = { photo: `Synthetic HERO-2 photo ${run}`, clip: `Synthetic HERO-2 clip ${run}` };
  for (const { kind, ext, contentType } of [
    { kind: "photo", ext: "jpg", contentType: "image/jpeg" },
    { kind: "clip", ext: "mp4", contentType: "video/mp4" },
  ] as const) {
    const id = randomUUID();
    const path = storagePathFor(ownerId, id, ext);
    const bytes = readFileSync(new URL(`./fixtures/synthetic-${kind}.${ext}`, import.meta.url));
    const draft = await publisher.from("media").insert({
      id,
      beach_id: BEACH.id,
      captured_on: DATE,
      kind,
      content_type: contentType,
      storage_path: path,
      caption: captions[kind],
    });
    assert.ifError(draft.error);
    assert.ifError((await publisher.storage.from("media").upload(path, bytes, { contentType })).error);
    if (kind === "clip") {
      await verifyClipFixture(createFixtureSql(process.env.SUPABASE_DB_URL ?? ""), publisher, ownerId, id);
    }
    const published = await publisher.rpc("publish_media", { p_media_id: id });
    assert.ifError(published.error);
    assert.equal(published.data, "published");
  }
  return captions;
}

async function publishLandingPhotos(t: TestContext, supabaseUrl: string) {
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(publicKey && serviceKey, "A local Supabase anon/publishable key and service-role key are required");
  const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(supabaseUrl) } };
  const admin = createClient(supabaseUrl, serviceKey, options);
  const publisher = createClient(supabaseUrl, publicKey, options);
  const email = `hero-2-landing-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  assert.ifError(error);
  assert.ok(data.user, "Creating the landing photographer must return a user");
  const ownerId = data.user.id;
  t.after(() => deleteAccountAndMedia(admin, ownerId));
  await signInFixtureByEmail(admin, publisher, email);
  const bytes = readFileSync(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));

  async function add(capturedOn: string, state: "published" | "draft" | "deleting") {
    const id = randomUUID();
    const path = storagePathFor(ownerId, id, "jpg");
    assert.ifError((await publisher.from("media").insert({
      id, beach_id: "dominical", captured_on: capturedOn, kind: "photo", content_type: "image/jpeg", storage_path: path,
    })).error);
    assert.ifError((await publisher.storage.from("media").upload(path, bytes, { contentType: "image/jpeg" })).error);
    if (state !== "draft") assert.ifError((await publisher.rpc("publish_media", { p_media_id: id })).error);
    if (state === "deleting") assert.ifError((await publisher.rpc("begin_media_deletion", { p_media_id: id })).error);
    return id;
  }

  const third = await add("2001-01-03", "published");
  const earlierSameDay = await add("2001-01-01", "published");
  const laterSameDay = await add("2001-01-01", "published");
  const second = await add("2001-01-02", "published");
  const fourth = await add("2001-01-04", "published");
  await add("2001-01-09", "draft");
  await add("2001-01-08", "deleting");
  return { listed: [fourth, third, second, laterSameDay, earlierSameDay] };
}

async function submitSearch(page: Page, beach: typeof BEACH, date: string) {
  const form = searchForm(page);
  await form.beach.selectOption({ label: beach.name });
  await form.date.fill(date);
  await form.submit.tap();
  await page.waitForURL((url) => (
    url.pathname === "/gallery" && url.searchParams.get("beach") === beach.id && url.searchParams.get("date") === date
  ));
}

async function assertGuestMedia(page: Page, caption: string) {
  await page.getByRole("heading", { name: caption, exact: true }).waitFor();
  await assertGuest(page);
  const report = page.getByRole("region", { name: "Report", exact: true });
  await report.getByRole("link", { name: "Sign in", exact: true }).waitFor();
  assert.equal(await report.getByRole("button", { name: "Send report" }).count(), 0);
  assert.equal(await page.getByRole("region", { name: /^(Your upload|Moderation)$/ }).count(), 0);
}

async function playAndScrub(page: Page, locator: Locator) {
  const video = await locator.elementHandle() as ElementHandle<HTMLVideoElement>;
  await page.waitForFunction((video) => video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA, video);
  assert.equal(await video.evaluate((video) => video.paused), true, "The clip should start paused");
  await locator.scrollIntoViewIfNeeded();

  // Playwright locators cannot reach Chromium's built-in controls. Find their
  // visible bounds via the accessibility tree, then send real touch input.
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  async function controlPoint(role: string, name: string, fraction: number) {
    const control = nodes.find((node) => !node.ignored && node.role?.value === role && node.name?.value === name);
    assert.ok(control?.backendDOMNodeId, `Missing native video control: ${name}`);
    const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: control.backendDOMNodeId });
    const [left, top, right, , , bottom] = model.border;
    assert.ok(right > left && bottom > top, `Native video control has no visible area: ${name}`);
    return { x: left + (right - left) * fraction, y: (top + bottom) / 2 };
  }
  const play = await controlPoint("button", "play", 0.5);
  const timeline = await controlPoint("slider", "video time scrubber", 0.62);

  const seek = await video.evaluateHandle((video) => {
    const event = { seeking: false, completedAt: null as number | null };
    video.addEventListener("seeking", () => { event.seeking = true; }, { once: true });
    video.addEventListener("seeked", () => { event.completedAt = video.currentTime; }, { once: true });
    return event;
  });
  await page.touchscreen.tap(play.x, play.y);
  const playing = await page.waitForFunction((video) => !video.paused && video.currentTime >= 0.1 && video.currentTime, video);
  const startedAt = await playing.jsonValue();
  assert.ok(startedAt, "Native Play must advance the clip before scrubbing");

  await page.touchscreen.tap(timeline.x, timeline.y);
  const completed = await page.waitForFunction((event) => event.seeking && event.completedAt, seek);
  const seekedAt = await completed.jsonValue();
  assert.ok(seekedAt && seekedAt >= startedAt + 0.75, "Tapping the timeline must seek forward");
  await page.waitForFunction(
    ({ video, seekedAt }) => !video.paused && video.currentTime >= seekedAt + 0.15,
    { video, seekedAt },
  );
  assert.equal(await video.evaluate((video) => video.error), null);
}

test("HERO-2: a signed-out visitor can find and play published media on a phone viewport", { timeout: 60_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const supabaseUrl = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const browser = await launchTestBrowser(t);
  const captions = await publishFixtures(t, supabaseUrl);
  const page = await newMobilePage(browser, VIEWPORT);
  const main = page.getByRole("main");
  const gallery = main.getByRole("list", { name: "Published media" });
  const form = searchForm(page);
  const photoCard = gallery.getByRole("link", { name: `View footage: ${captions.photo} (photo)`, exact: true });
  const clipCard = gallery.getByRole("link", { name: `View footage: ${captions.clip} (clip)`, exact: true });
  const changeSearch = main.getByRole("link", { name: "Change search", exact: true });
  const backToResults = main.getByRole("link", { name: "Back to results", exact: true });
  const current = page.getByRole("navigation", { name: "Main" }).locator("a[aria-current]");

  await page.goto(`${appUrl}/`);
  await main.getByRole("heading", { name: "Find your surf", exact: true }).waitFor();
  await assertGuest(page);
  assert.equal(await current.getAttribute("href"), "/");
  assert.equal(await current.getAttribute("aria-current"), "page");
  await assertNoOverflow(page);
  const openApp = main.getByRole("link", { name: "Open app", exact: true });
  assert.equal(await openApp.getAttribute("href"), "/gallery");
  const openAppBox = await openApp.boundingBox();
  const navigationBox = await page.getByRole("navigation", { name: "Main" }).boundingBox();
  assert.ok(openAppBox && navigationBox && openAppBox.y + openAppBox.height <= navigationBox.y, "Open app must be above the fold");
  await openApp.tap();
  await main.getByRole("heading", { name: "Find your footage", exact: true, level: 1 }).waitFor();
  assert.equal(await current.getAttribute("href"), "/gallery");
  assert.equal(await current.getAttribute("aria-current"), "page");

  await form.date.fill(DATE);
  await form.submit.tap();
  assert.ok(await form.beach.evaluate((beach: HTMLSelectElement) => beach.validity.valueMissing));
  assert.equal(new URL(page.url()).search, "", "A missing beach must keep the visitor on the search form");
  await form.beach.selectOption({ label: BEACH.name });
  await form.date.fill("");
  await form.submit.tap();
  assert.ok(await form.date.evaluate((date: HTMLInputElement) => date.validity.valueMissing));
  assert.equal(new URL(page.url()).search, "", "A missing date must keep the visitor on the search form");

  await submitSearch(page, BEACH, DATE);
  await photoCard.waitFor();
  await clipCard.waitFor();
  assert.equal(await current.getAttribute("aria-current"), "page");
  await assertNoOverflow(page);

  await photoCard.tap();
  await assertGuestMedia(page, captions.photo);
  assert.equal(await current.getAttribute("href"), "/gallery");
  assert.equal(await current.getAttribute("aria-current"), "location");
  await assertDecodedFixturePhoto(main.getByRole("img", { name: captions.photo, exact: true }));
  await assertNoOverflow(page);

  await backToResults.tap();
  await clipCard.waitFor();
  await changeSearch.tap();
  assert.equal(await form.beach.inputValue(), BEACH.id);
  assert.equal(await form.date.inputValue(), DATE);
  await assertNoOverflow(page);

  await submitSearch(page, BEACH, DATE);
  await clipCard.tap();
  await assertGuestMedia(page, captions.clip);
  await playAndScrub(page, main.locator("video[controls]").and(main.getByLabel(captions.clip, { exact: true })));
  await assertNoOverflow(page);

  await backToResults.tap();
  await photoCard.waitFor();
  for (const [beach, date] of [[BEACH, OTHER_DATE], [OTHER_BEACH, DATE]] as const) {
    await changeSearch.tap();
    await submitSearch(page, beach, date);
    await main.getByText("Nothing published for this beach and day yet.", { exact: false }).waitFor();
    assert.equal(await gallery.count(), 0);
    await assertNoOverflow(page);
  }

  await changeSearch.tap();
  await submitSearch(page, BEACH, INVALID_DATE);
  const alert = main.getByRole("alert");
  await alert.waitFor();
  assert.equal(await alert.textContent(), "Choose a valid date that is not in the future.");
  assert.equal(await gallery.count(), 0);
  assert.equal(await form.beach.inputValue(), BEACH.id);
  await assertNoOverflow(page);

  await form.date.fill(DATE);
  await form.submit.tap();
  await photoCard.waitFor();
  await clipCard.waitFor();
  assert.equal(await alert.count(), 0);
  await assertGuest(page);
  await assertNoOverflow(page);
});

// Expects a disposable stack with no other published media.
test("HERO-2: the landing page shows the six newest public captures and defers media", { timeout: 60_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const supabaseUrl = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const browser = await launchTestBrowser(t);
  const older = await publishFixtures(t, supabaseUrl);
  const newer = await publishLandingPhotos(t, supabaseUrl);
  const page = await newMobilePage(browser, VIEWPORT);
  const requested: string[] = [];
  page.on("request", (request) => {
    const match = /\/api\/media\/([0-9a-f-]+)/.exec(request.url());
    if (match) requested.push(match[1]);
  });

  await page.goto(`${appUrl}/`, { waitUntil: "networkidle" });
  await assertGuest(page);
  const feed = page.getByRole("region", { name: "Latest captures", exact: true });
  const cards = feed.getByRole("listitem").getByRole("link");
  assert.equal(await cards.count(), 6);
  const hrefs = await cards.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  assert.deepEqual(hrefs.slice(0, 5), newer.listed.map((id) => `/media/${id}`),
    "Newest capture date first, then newest publication; drafts and items being deleted are excluded");
  const clipCard = cards.nth(5);
  assert.match(await clipCard.innerText(), new RegExp(`Tap to watch clip[\\s\\S]*Clip[\\s\\S]*Pavones[\\s\\S]*Feb 29, 2000[\\s\\S]*${older.clip}`));
  assert.match(await cards.first().innerText(), /Photo[\s\S]*Playa Dominical[\s\S]*Jan 4, 2001/);
  await assertDecodedFixturePhoto(cards.first().locator("img"));
  assert.equal(await page.locator("video").count(), 0);
  const clipId = hrefs[5]!.split("/").at(-1)!;
  assert.ok(!requested.includes(clipId), "The landing page must not request clip bytes");
  assert.ok(!requested.includes(newer.listed[4]), "An off-screen photo must wait until it is scrolled into view");
  await assertNoOverflow(page);

  await cards.nth(4).scrollIntoViewIfNeeded();
  await assertDecodedFixturePhoto(cards.nth(4).locator("img"));
  await clipCard.tap();
  await page.waitForURL(`${appUrl}${hrefs[5]}`);
  await assertGuestMedia(page, older.clip);

  await page.route(`**/api/media/${newer.listed[0]}`, (route) => route.abort());
  await page.goto(`${appUrl}/`);
  await cards.first().getByText("Photo preview unavailable. Open details.", { exact: true }).waitFor();
  assert.equal(await cards.first().getAttribute("href"), `/media/${newer.listed[0]}`);
});
