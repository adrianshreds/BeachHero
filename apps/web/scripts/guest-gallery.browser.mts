import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { chromium, type ElementHandle, type Locator, type Page } from "playwright";
import { storagePathFor } from "../src/lib/media/rules.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";

const BEACH = { name: "Pavones", id: "pavones" };
const OTHER_BEACH = { name: "Tamarindo", id: "tamarindo" };
const DATE = "2000-02-29";
const OTHER_DATE = "2000-03-01";
const INVALID_DATE = "1999-12-31";
const VIEWPORT = { width: 390, height: 844 };
const SUPABASE_OPTIONS = { auth: { persistSession: false, autoRefreshToken: false } };

function localUrl(envName: string) {
  const value = process.env[envName];
  assert.ok(value, `${envName} is required`);
  const url = new URL(value);
  assert.ok(
    url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
    `${envName} must point to a local HTTP test service`,
  );
  return url.origin;
}

async function publishFixtures(t: TestContext, supabaseUrl: string) {
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(publicKey && serviceKey, "A local Supabase anon/publishable key and service-role key are required");
  const admin = createClient(supabaseUrl, serviceKey, SUPABASE_OPTIONS);
  const publisher = createClient(supabaseUrl, publicKey, SUPABASE_OPTIONS);
  const run = randomUUID();
  const email = `hero-2-${run}@example.test`;
  const password = `Synthetic-${randomUUID()}`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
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
  assert.ifError((await publisher.auth.signInWithPassword({ email, password })).error);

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
    const published = await publisher.rpc("publish_media", { p_media_id: id });
    assert.ifError(published.error);
    assert.equal(published.data, "published");
  }
  return captions;
}

function searchForm(page: Page) {
  const form = page.getByRole("search", { name: "Find media by beach and date" });
  return {
    beach: form.getByRole("combobox", { name: "Beach", exact: true }),
    date: form.getByLabel("Date", { exact: true }),
    submit: form.getByRole("button", { name: "Find photos and clips", exact: true }),
  };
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

async function assertNoOverflow(page: Page) {
  const layout = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert.equal(layout.viewport, VIEWPORT.width, `Wrong layout viewport on ${page.url()}`);
  assert.ok(
    Math.max(layout.document, layout.body) <= layout.viewport,
    `Horizontal overflow on ${page.url()}: ${JSON.stringify(layout)}`,
  );
}

async function assertGuest(page: Page) {
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Photographer sign in" }).waitFor();
  assert.equal(await nav.getByRole("link", { name: /^(Upload|My uploads|Reports)$/ }).count(), 0);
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
  const browserEnv = { ...process.env };
  delete browserEnv.SUPABASE_SERVICE_ROLE_KEY;
  const browser = await chromium.launch({ channel: "chromium", args: ["--lang=en-US"], env: browserEnv });
  t.after(() => browser.close());
  const captions = await publishFixtures(t, supabaseUrl);
  const page = await browser.newPage({ viewport: VIEWPORT, locale: "en-US", isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8_000);
  const main = page.getByRole("main");
  const gallery = main.getByRole("list", { name: "Published media" });
  const form = searchForm(page);
  const photoCard = gallery.getByRole("link", { name: `Open photo: ${captions.photo}`, exact: true });
  const clipCard = gallery.getByRole("link", { name: `Open clip: ${captions.clip}`, exact: true });

  await page.goto(`${appUrl}/`);
  await main.getByRole("heading", { name: "Find your surf photos and clips" }).waitFor();
  await assertGuest(page);
  await assertNoOverflow(page);

  await form.date.fill(DATE);
  await form.submit.tap();
  assert.ok(await form.beach.evaluate((beach: HTMLSelectElement) => beach.validity.valueMissing));
  assert.equal(new URL(page.url()).pathname, "/", "A missing beach must keep the visitor on the search form");
  await form.beach.selectOption({ label: BEACH.name });
  await form.date.fill("");
  await form.submit.tap();
  assert.ok(await form.date.evaluate((date: HTMLInputElement) => date.validity.valueMissing));
  assert.equal(new URL(page.url()).pathname, "/", "A missing date must keep the visitor on the search form");

  await submitSearch(page, BEACH, DATE);
  await photoCard.waitFor();
  await clipCard.waitFor();
  await assertNoOverflow(page);

  await photoCard.tap();
  await assertGuestMedia(page, captions.photo);
  const photo = main.getByRole("img", { name: captions.photo, exact: true });
  await photo.waitFor();
  assert.deepEqual(await photo.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }), [320, 180]);
  await assertNoOverflow(page);

  await main.getByRole("link", { name: /^← Pavones,/ }).tap();
  await clipCard.waitFor();
  assert.equal(await form.beach.inputValue(), BEACH.id);
  assert.equal(await form.date.inputValue(), DATE);
  await assertNoOverflow(page);

  await clipCard.tap();
  await assertGuestMedia(page, captions.clip);
  await playAndScrub(page, main.locator("video[controls]").and(main.getByLabel(captions.clip, { exact: true })));
  await assertNoOverflow(page);

  await main.getByRole("link", { name: /^← Pavones,/ }).tap();
  await photoCard.waitFor();
  for (const [beach, date] of [[BEACH, OTHER_DATE], [OTHER_BEACH, DATE]] as const) {
    await submitSearch(page, beach, date);
    await main.getByText("Nothing published for this beach and day yet.", { exact: false }).waitFor();
    assert.equal(await gallery.count(), 0);
    await assertNoOverflow(page);
  }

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
