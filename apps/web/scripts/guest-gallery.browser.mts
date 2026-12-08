import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type ElementHandle, type Locator, type Page } from "playwright";
import { formatDate } from "../src/lib/beaches.ts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";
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

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

async function publishFixtures(t: TestContext, capturedOn = DATE) {
  const run = randomUUID();
  const owner = await fx.account("hero-2");
  t.after(() => fx.cleanup(owner));
  const captions = { photo: `Synthetic HERO-2 photo ${run}`, clip: `Synthetic HERO-2 clip ${run}` };
  for (const kind of ["photo", "clip"] as const) {
    await fx.published(owner, { kind, beach: BEACH.id, capturedOn, caption: captions[kind] });
  }
  return captions;
}

async function landingPhotographer(t: TestContext, appUrl: string) {
  const owner = await fx.account("hero-2-landing");
  t.after(() => fx.cleanup(owner));
  const previewStatus = async (id: string) => (await fetch(`${appUrl}/api/media/${id}?preview=card`)).status;

  return async function add(capturedOn: string, state: "published" | "draft" | "deleting" = "published") {
    const draft = await fx.draft(owner, { beach: "dominical", capturedOn });
    const id = draft.id;
    if (state === "draft") {
      assert.equal(await previewStatus(id), 404, "A draft has no public preview");
      return id;
    }
    await fx.publish(owner, id);
    if (state === "deleting") {
      assert.equal(await previewStatus(id), 200);
      assert.equal((await fx.as(owner).rpc("begin_media_deletion", { p_media_id: id })).error, null);
      assert.equal(await previewStatus(id), 404, "A generated preview must not outlive the start of deletion");
    }
    return id;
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
  const browser = await launchTestBrowser(t);
  const captions = await publishFixtures(t);
  const page = await newMobilePage(browser, VIEWPORT);
  // The landing's map must not depend on Google's real servers: with the suite's synthetic key Google refuses it
  // about a second after load and the map turns into the beach list, 396 px shorter, so the captures below jump
  // up under a tap that is already on its way (CI run on 473bb60: the tap opened the next capture).
  await fakeGoogle(page);
  const main = page.getByRole("main");
  const gallery = main.getByRole("list", { name: "Published media" });
  const form = searchForm(page);
  const photoCard = gallery.getByRole("link", { name: `View footage: ${captions.photo} (photo)`, exact: true });
  const clipCard = gallery.getByRole("link", { name: `View footage: ${captions.clip} (clip)`, exact: true });
  const changeSearch = main.getByRole("link", { name: "Change search", exact: true });
  const backToResults = main.getByRole("link", { name: "Back to results", exact: true });
  const current = page.getByRole("navigation", { name: "Main" }).locator("a[aria-current]");

  await page.goto(`${appUrl}/`);
  await main.getByRole("heading", { name: "Catch the Wave", exact: true }).waitFor();
  assert.equal(await main.getByRole("link", { name: "Share a capture", exact: true }).getAttribute("href"), "/upload");
  await assertNoOverflow(page);
  const findFootage = main.getByRole("link", { name: "Find my footage", exact: true });
  assert.equal(await findFootage.getAttribute("href"), "/gallery");
  const actionBox = await findFootage.boundingBox();
  assert.ok(actionBox && actionBox.y + actionBox.height <= VIEWPORT.height, "Find my footage must be in the initial viewport");
  await findFootage.tap();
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
    await main.getByText("No captures from this beach on that date.", { exact: false }).waitFor();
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

test("HERO-24: a signed-out clip page offers one Back to results, above the player on phones", { timeout: 90_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("hero-24");
  t.after(() => fx.cleanup(owner));
  const beach = { name: "Playa Dominical", id: "dominical" };
  const date = "2000-03-02";
  const clip = await fx.published(owner, { kind: "clip", beach: beach.id, capturedOn: date, caption: `Synthetic HERO-24 clip ${randomUUID()}` });
  const results = `/gallery?beach=${beach.id}&date=${date}`;
  const copy = {
    en: { back: "Back to results", download: "Sign in to download", skip: "Skip to content", change: "Change search" },
    "es-CR": { back: "Volver a los resultados", download: "Inicie sesión para descargar", skip: "Ir al contenido", change: "Cambiar búsqueda" },
  } as const;
  // The visible name of the focused element, without decoration hidden from assistive technology.
  const focusedName = (page: Page) => page.evaluate(() => {
    const copy = document.activeElement?.cloneNode(true) as Element | undefined;
    copy?.querySelectorAll("[aria-hidden=true]").forEach((hidden) => hidden.remove());
    return copy?.textContent?.trim() ?? "";
  });

  for (const locale of ["en", "es-CR"] as const) {
    for (const viewport of [{ width: 360, height: 740 }, { width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1280, height: 800 }]) {
      const phone = viewport.width < 700;
      const where = `${locale} ${viewport.width}x${viewport.height}`;
      const context = await browser.newContext({ viewport, locale: locale === "en" ? "en-US" : "es-CR", isMobile: phone, hasTouch: phone });
      t.after(() => context.close());
      await context.addCookies([{ name: "bh-locale", value: locale, url: appUrl }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const main = page.getByRole("main");
      const text = copy[locale];

      // Arrive from the beach and date search, as a visitor does.
      await page.goto(`${appUrl}${results}`);
      const card = main.locator(`a[href="/media/${clip.id}"]`);
      await (phone ? card.tap() : card.click());
      await page.waitForURL(`${appUrl}/media/${clip.id}`);
      const video = main.locator("video[controls]");
      await video.waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));

      const back = main.getByRole("link", { name: text.back, exact: true });
      assert.equal(await back.count(), 1, `${where}: exactly one exposed Back to results`);
      assert.equal(await page.locator(`a[href="${results}"]`).filter({ visible: true }).count(), 1, `${where}: one visible link back`);
      assert.equal(await back.getAttribute("href"), results, `${where}: same beach and date`);
      const box = await back.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44, `${where}: 44 px target (${JSON.stringify(box)})`);
      const layout = await back.evaluate((link) => {
        const player = document.querySelector("main video")!;
        const bar = document.querySelector<HTMLElement>(".coastal-navigation")!;
        return {
          beforePlayer: Boolean(link.compareDocumentPosition(player) & Node.DOCUMENT_POSITION_FOLLOWING),
          inSideColumn: Boolean(link.closest(".coastal-side-stack")),
          barTop: getComputedStyle(bar).position === "fixed" ? bar.getBoundingClientRect().top : Infinity,
        };
      });
      if (phone) {
        assert.ok(layout.beforePlayer && !layout.inSideColumn, `${where}: above the player`);
        assert.ok(box.y >= 0 && box.y + box.height <= Math.min(layout.barTop, viewport.height),
          `${where}: visible without scrolling and clear of the bottom bar (${box.y}+${box.height}, bar ${layout.barTop})`);
      } else {
        assert.ok(!layout.beforePlayer && layout.inSideColumn, `${where}: keeps its place beside the player`);
      }
      await assertNoOverflow(page);

      // Keyboard: skip link, then Back first on phones; after Download on wider screens.
      await page.keyboard.press("Tab");
      assert.equal(await focusedName(page), text.skip, `${where}: skip link first`);
      await page.keyboard.press("Enter");
      const order: string[] = [];
      for (let i = 0; i < 15 && order.at(-1) !== text.back; i++) {
        await page.keyboard.press("Tab");
        order.push(await focusedName(page));
      }
      if (phone) assert.equal(order[0], text.back, `${where}: first stop after the skip link (${order.join(" | ")})`);
      else assert.ok(order.indexOf(text.download) >= 0 && order.indexOf(text.download) < order.indexOf(text.back), `${where}: ${order.join(" | ")}`);
      const ring = await back.evaluate((link) => ({ focused: link.matches(":focus-visible"), style: getComputedStyle(link).outlineStyle, width: parseFloat(getComputedStyle(link).outlineWidth) }));
      assert.ok(ring.focused && ring.style === "solid" && ring.width >= 2, `${where}: visible focus ring ${JSON.stringify(ring)}`);

      // The clip plays as a guest, then Back returns to the same search.
      assert.ok(await video.evaluate(async (player: HTMLVideoElement) => {
        player.muted = true;
        await player.play();
        await new Promise((resolve) => setTimeout(resolve, 300));
        return !player.paused && player.currentTime > 0 && player.error === null;
      }), `${where}: guest playback`);
      await (phone ? back.tap() : back.click());
      await page.waitForURL((url) => url.pathname === "/gallery" && url.searchParams.get("beach") === beach.id && url.searchParams.get("date") === date);
      const summary = main.locator(".coastal-summary dd");
      assert.deepEqual(await summary.allTextContents(), [beach.name, formatDate(date, locale)], `${where}: same selection shown`);
      await card.waitFor();
      await main.getByRole("link", { name: text.change, exact: true }).click();
      assert.equal(await main.locator("select[name=beach]").inputValue(), beach.id);
      assert.equal(await main.locator("input[name=date]").inputValue(), date);
      await context.close();
    }
  }
});

// Browser zoom lays the page out at fractional CSS widths that viewport emulation (whole pixels) never produces.
// Near 125% zoom on an 875 px window Chromium matched both `max-width: 699.98px` and `min-width: 700px`, and
// two complementary-looking rules then hid both links (review of 690a7ad).
test("HERO-24: Back to results stays available at fractional widths around the 700 px switch", { timeout: 90_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const owner = await fx.account("hero-24-zoom");
  t.after(() => fx.cleanup(owner));
  const beach = "dominical";
  const date = "2000-03-03";
  const clip = await fx.published(owner, { kind: "clip", beach, capturedOn: date });
  const results = `/gallery?beach=${beach}&date=${date}`;
  const extension = fileURLToPath(new URL("./fixtures/zoom-extension", import.meta.url));
  const profile = mkdtempSync(join(tmpdir(), "hero24-zoom-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", viewport: null,
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/(SECRET|PASSWORD|TOKEN|_KEY|DB_URL|DATABASE_URL)/i.test(name))),
    args: ["--lang=en-US", "--window-size=875,700", `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  t.after(() => context.close());
  await context.route("**/*", (route) => route.request().url().startsWith(`${appUrl}/`) ? route.continue() : route.abort());
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(8_000);
  type ZoomApi = { chrome: { tabs: {
    query(filter: { active: boolean }): Promise<{ id?: number }[]>;
    setZoom(tabId: number, factor: number): Promise<void>;
  } } };
  const setZoom = (factor: number) => worker.evaluate(async (factor) => {
    const { tabs } = (globalThis as unknown as ZoomApi).chrome;
    const [tab] = await tabs.query({ active: true });
    await tabs.setZoom(tab.id!, factor);
  }, factor);

  for (const [locale, name] of [["en", "Back to results"], ["es-CR", "Volver a los resultados"]] as const) {
    await context.addCookies([{ name: "bh-locale", value: locale, url: appUrl }]);
    await setZoom(1);
    await page.goto(`${appUrl}/media/${clip.id}`);
    await page.locator("main video[controls]").waitFor();
    const width = await page.evaluate(() => innerWidth);
    for (const target of [699, 699.97, 699.985, 699.995, 700, 701]) {
      await setZoom(width / target);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const where = `${locale} at ${target} CSS px (${await page.evaluate(() => JSON.stringify({
        small: matchMedia("(max-width: 699.98px)").matches, wide: matchMedia("(min-width: 700px)").matches,
      }))})`;
      const back = page.getByRole("main").getByRole("link", { name, exact: true });
      assert.equal(await back.count(), 1, `${where}: exactly one exposed Back to results`);
      assert.equal(await page.locator(`main a[href="${results}"]`).filter({ visible: true }).count(), 1, `${where}: one visible link`);
      assert.equal(await back.getAttribute("href"), results, `${where}: same beach and date`);
      await back.focus();
      assert.ok(await back.evaluate((link) => link === document.activeElement), `${where}: focusable`);
      const phone = target < 700;
      const inSideColumn = await back.evaluate((link) => Boolean(link.closest(".coastal-side-stack")));
      // Between 699.98 and 700 either placement is acceptable; outside it each width keeps its own.
      if (target <= 699.97 || target >= 700) assert.equal(inSideColumn, !phone, `${where}: placement`);
    }
  }
});

test("HERO-2: the landing highlights the gallery on compact phones and desktop", { timeout: 30_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  for (const viewport of [{ width: 320, height: 568 }, { width: 1440, height: 900 }]) {
    const page = viewport.width < 768
      ? await newMobilePage(browser, viewport)
      : await browser.newPage({ viewport, locale: "en-US" });
    await fakeGoogle(page);
    try {
      await page.goto(appUrl);
      const landing = page.getByRole("main");
      await landing.getByRole("heading", { name: "Catch the Wave", level: 1 }).waitFor();
      const findFootage = landing.getByRole("link", { name: "Find my footage", exact: true });
      assert.equal(await findFootage.getAttribute("href"), "/gallery");
      const actionBox = await findFootage.boundingBox();
      assert.ok(actionBox && actionBox.y >= 0);
      if (viewport.width >= 390) assert.ok(actionBox.y + actionBox.height <= viewport.height);
      await landing.getByText("Someone on the beach might have caught your ride. Find your photos and clips by beach and date.", { exact: true }).waitFor();
      const publishInvite = landing.getByRole("region", { name: "Shot the session?" });
      assert.equal(await publishInvite.getByRole("link", { name: "Publish a capture", exact: true }).getAttribute("href"), "/upload");
      await assertNoOverflow(page);
      const masthead = page.getByRole("banner");
      assert.equal(await masthead.count(), 1);
      const skip = page.getByRole("link", { name: "Skip to content", exact: true });
      await page.keyboard.press("Tab");
      assert.ok(await skip.evaluate((element) => element === document.activeElement));
      await landing.getByRole("link", { name: "Share a capture", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
    } finally {
      await page.close();
    }
  }
});

// Safe on a reused disposable stack. Its six cards use the latest capture date the database
// accepts (UTC tomorrow) and the latest publication times, so earlier rows cannot displace
// them. Nothing else may publish while it runs.
test("HERO-2: the landing page shows the six newest public captures and defers media", { timeout: 60_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const today = new Date().toISOString().slice(0, 10);
  const newest = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
  const add = await landingPhotographer(t, appUrl);
  const seventh = await add(newest);
  const fixtures = await publishFixtures(t, newest);
  const latestFour: string[] = [];
  for (let i = 0; i < 4; i++) latestFour.unshift(await add(newest));
  const olderDate = await add(today);
  const draft = await add(newest, "draft");
  const deleting = await add(newest, "deleting");

  const page = await newMobilePage(browser, VIEWPORT);
  // The landing's map must not depend on Google's real servers: with the suite's synthetic key Google refuses it
  // about a second after load and the map turns into the beach list, 396 px shorter, so the captures below jump
  // up under a tap that is already on its way (CI run on 473bb60: the tap opened the next capture).
  await fakeGoogle(page);
  const requested: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/media/")) requested.push(url.pathname.slice("/api/media/".length) + url.search);
  });

  await page.goto(`${appUrl}/`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Find my footage", exact: true }).waitFor();
  const poster = page.locator(".landing-poster img");
  assert.ok(await poster.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return image.currentSrc.includes("/landing/beachhero-poster-") && image.currentSrc.endsWith(".webp");
  }));

  const feed = page.getByRole("region", { name: "Latest captures", exact: true });
  const cards = feed.getByRole("listitem").getByRole("link");
  assert.equal(await cards.count(), 6);
  const hrefs = await cards.evaluateAll((links) => links.map((link) => link.getAttribute("href")!));
  assert.deepEqual(hrefs.slice(0, 4), latestFour.map((id) => `/media/${id}`), "Same capture date: newest publication first");
  const [clipCard, photoCard] = [cards.nth(4), cards.nth(5)];
  assert.match(await clipCard.innerText(), new RegExp(`Watch clip[\\s\\S]*Clip[\\s\\S]*Pavones[\\s\\S]*${fixtures.clip}`));
  assert.match(await photoCard.innerText(), new RegExp(`Photo[\\s\\S]*Pavones[\\s\\S]*${fixtures.photo}`));
  assert.ok((await cards.first().innerText()).includes(formatDate(newest)));
  for (const excluded of [seventh, olderDate, draft, deleting]) {
    assert.ok(!hrefs.includes(`/media/${excluded}`),
      "The limit, an older capture date, drafts and items being deleted keep rows out");
  }
  const [clipId, photoId] = [hrefs[4], hrefs[5]].map((href) => href.split("/").at(-1)!);
  assert.ok(!requested.some((request) => request.startsWith(photoId)), "An off-screen photo must wait until scrolled into view");
  await cards.first().scrollIntoViewIfNeeded();
  await assertDecodedFixturePhoto(cards.first().locator("img"));
  assert.equal(await page.locator("video").count(), 0);
  assert.ok(requested.every((request) => /\?preview=card$/.test(request)), "The landing page never requests originals");
  assert.ok(!requested.some((request) => request.startsWith(clipId)), "The landing page must not request clip bytes");
  await assertNoOverflow(page);

  await photoCard.scrollIntoViewIfNeeded();
  await assertDecodedFixturePhoto(photoCard.locator("img"));
  assert.ok(requested.includes(`${photoId}?preview=card`));
  await clipCard.tap();
  await page.waitForURL(`${appUrl}${hrefs[4]}`);
  await assertGuestMedia(page, fixtures.clip);

  await page.goto(`${appUrl}/`);
  await cards.first().tap();
  await page.waitForURL(`${appUrl}/media/${latestFour[0]}`);
  assert.equal(await page.getByRole("main").locator("img[src^='/api/media/']").getAttribute("src"),
    `/api/media/${latestFour[0]}`, "Detail keeps the original");

  await page.route(new RegExp(`/api/media/${latestFour[0]}\\?preview=`), (route) => route.abort());
  await page.goto(`${appUrl}/`);
  await poster.waitFor();
  await cards.first().scrollIntoViewIfNeeded();
  await cards.first().getByText("Photo preview unavailable. Open details.", { exact: true }).waitFor();
  assert.equal(await cards.first().getAttribute("href"), `/media/${latestFour[0]}`);
});
