import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import type { Locator, Page } from "playwright";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS } from "../src/lib/landing-beach.ts";
import { toScreen, WORLD_LAT } from "../src/lib/maps/camera.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";
import { assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { backgroundTab, fakeGoogle, mapsState, showTab } from "./lib/fake-google-maps.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { weeklyClipFixtures } from "./lib/weekly-clip-fixture.mts";
import {
  active, assertPlayerClear, assertReachable, bar, clipRequests, cluster, DESKTOP, expand, listBeach, LIVE_BUG, locationFixture,
  mapBoxes, mapFrame, mini, miniIs, miniTitle, panel, PHONE, pin, pins, question, reachEvery, settled, showBeach, source, videos,
} from "./lib/home-map-page.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const name = (page: Page) => panel(page).getByRole("heading", { level: 3 });
const UNAVAILABLE = "The map is not available right now. Choose a beach from the list; everything else still works.";

// The player's state changes quickly with three-second synthetic clips: the page watches for it from
// before the action that starts playback.
async function sawState(page: Page, state: string) {
  await page.evaluate((expected) => {
    (window as unknown as { __stateSeen: Promise<void> }).__stateSeen = new Promise<void>((resolve, reject) => {
      const now = () => document.querySelector("[data-mini-player]")?.getAttribute("data-state") === expected;
      if (now()) return resolve();
      const watcher = new MutationObserver(() => { if (now()) { watcher.disconnect(); clearTimeout(giveUp); resolve(); } });
      const giveUp = setTimeout(() => { watcher.disconnect(); reject(new Error(`The player never reached "${expected}"`)); }, 8_000);
      watcher.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["data-state"], childList: true });
    });
    (window as unknown as { __stateSeen: Promise<void> }).__stateSeen.catch(() => undefined);
  }, state);
  return () => page.evaluate(() => (window as unknown as { __stateSeen: Promise<void> }).__stateSeen);
}

async function notNow(page: Page) {
  await question(page).getByRole("button", { name: "Not now" }).click();
  await question(page).waitFor({ state: "detached" });
}

test("map-world: the whole world first, one Costa Rica marker, the question card, and no clip or location call", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  for (const [viewport, phone] of [[LIVE_BUG, false], [PHONE, true]] as const) {
    for (const locale of ["en", "es-CR"] as const) {
      const context = await browser.newContext({ viewport, locale: "en-US", isMobile: phone, hasTouch: phone });
      if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      const scripts: URL[] = [];
      await fakeGoogle(page, scripts);
      const location = await locationFixture(page, { latitude: 9.25, longitude: -83.86, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
      const clips = clipRequests(page);
      await page.goto(app, { waitUntil: "networkidle" });
      await settled(page);
      const where = `${viewport.width}px ${locale}`;
      assert.equal(scripts.length, 1);
      assert.equal(scripts[0].searchParams.get("language"), locale === "en" ? "en" : "es-419", `Google's own labels in Latin American Spanish (${where})`);
      assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world");
      // The provider's whole world exactly once: the map is staged as a square the size of one world, every
      // longitude from edge to edge and pole to pole (about 85°, Arctic and Antarctica) inside the room the
      // cards leave, the desktop's question card beside it, not over it. Fake Google: the projection maths,
      // not real tiles (the real renderer is a separate check).
      await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-stage") === "world");
      await settled(page);
      const frame = (await mapFrame(page).boundingBox())!;
      const bodyBox = (await page.locator(".landing-map-body").boundingBox())!;
      const options = (await mapsState(page)).options[0] as Record<string, unknown> & { zoom: number; minZoom: number; center: { lat: number; lng: number };
        restriction: { latLngBounds: { north: number; south: number; east: number; west: number } }; zoomControlOptions: { position: number } };
      const cameras = (await mapsState(page)).cameras;
      const opening = cameras.at(-1) ?? { zoom: options.zoom, center: options.center };
      const cardBox = (await question(page, locale === "en" ? "Show clips near you?" : "¿Mostrar videos cerca de usted?").boundingBox())!;
      const cardEnd = phone ? cardBox.y + cardBox.height - frame.y : 0;
      const size = { w: frame.width, h: frame.height };
      const across = [toScreen({ lat: 0, lng: -179.999 }, opening, size).x, toScreen({ lat: 0, lng: 179.999 }, opening, size).x];
      const down = [toScreen({ lat: WORLD_LAT, lng: 0 }, opening, size).y, toScreen({ lat: -WORLD_LAT, lng: 0 }, opening, size).y];
      assert.ok(Math.abs(256 * 2 ** opening.zoom - size.w) <= 1, `the map is one world wide at ${where}: zoom ${opening.zoom}, ${size.w}px`);
      assert.ok(Math.abs(across[0]) <= 1 && Math.abs(across[1] - size.w) <= 1, `every longitude once, date line at both edges, at ${where}: ${across}`);
      // (2 px: at 390 px the room under the card is 253 px, just under Google's smallest world of 256 px.)
      assert.ok(down[0] >= cardEnd - 2 && down[1] <= size.h - 40 + 2, `pole to pole, clear of the question card and the attribution, at ${where}: ${down} (card to ${cardEnd})`);
      if (!phone) assert.ok(frame.x + frame.width <= cardBox.x + 0.5, `the question card is beside the world, not over it, at ${where}`);
      assert.ok(frame.x >= bodyBox.x - 0.5 && frame.x + frame.width <= bodyBox.x + bodyBox.width + 0.5);
      t.diagnostic(`world view ${where}: map ${Math.round(frame.x - bodyBox.x)}+${Math.round(size.w)} of ${Math.round(bodyBox.width)} x ${Math.round(size.h)}, zoom ${opening.zoom.toFixed(3)}, date line ${across.map(Math.round)}, poles ${down.map(Math.round)} (card to ${Math.round(cardEnd)})`);
      assert.equal(options.minZoom, options.zoom);
      assert.equal(options.isFractionalZoomEnabled, true);
      assert.deepEqual(options.restriction.latLngBounds, { north: 85, south: -85, west: -180, east: 180 });
      assert.equal(options.controlSize, 44);
      assert.equal(options.zoomControlOptions.position, 9, "zoom buttons at the bottom right");
      if (phone) assert.equal(options.gestureHandling, "cooperative", "one finger scrolls the page on a phone");
      else assert.deepEqual([options.gestureHandling, options.scrollwheel], ["greedy", false], "the wheel scrolls the page on a desktop");
      // One marker for Costa Rica, no beach buttons yet.
      assert.equal(await cluster(page).count(), 1);
      assert.equal(await cluster(page).getAttribute("aria-label"), locale === "en" ? "Costa Rica, 5 beaches. Press to zoom in." : "Costa Rica, 5 playas. Presione para acercar el mapa.");
      assert.equal(await pins(page).count(), 0);
      const marker = (await cluster(page).boundingBox())!;
      assert.ok(marker.width >= 44 && marker.height >= 44);
      // The question card is on the map, not a dialog, and takes no focus.
      const card = question(page, locale === "en" ? "Show clips near you?" : "¿Mostrar videos cerca de usted?");
      await card.waitFor();
      assert.equal(await page.getByRole("dialog").count(), 0);
      assert.ok(await page.evaluate(() => document.activeElement === document.body));
      const box = (await card.boundingBox())!;
      assert.ok(box.x >= bodyBox.x && box.y >= bodyBox.y && box.x + box.width <= bodyBox.x + bodyBox.width && box.y + box.height <= bodyBox.y + bodyBox.height);
      assert.ok(!(marker.x < box.x + box.width && box.x < marker.x + marker.width && marker.y < box.y + box.height && box.y < marker.y + marker.height),
        "the card does not cover the Costa Rica marker");
      const allow = card.getByRole("button", { name: locale === "en" ? "Allow location check" : "Permitir la verificación de ubicación" });
      assert.deepEqual(await allow.evaluate((button) => [getComputedStyle(button).backgroundColor, getComputedStyle(button).color]),
        ["rgb(31, 50, 59)", "rgb(251, 252, 250)"], "Allow is dark Coastal ink with paper text");
      for (const button of await card.getByRole("button").all()) {
        const target = (await button.boundingBox())!;
        assert.ok(target.width >= 44 && target.height >= 44);
      }
      await assertNoOverflow(page);
      assert.equal(await location.calls(), 0);
      assert.deepEqual(clips, []);
      assert.equal(await videos(page).count(), 0);
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/first-load-${viewport.width}-${locale}.png` });
      if (locale === "en") {
        // Zoomed in by the visitor (Google's + or a pinch), the map fills its frame again and keeps that zoom;
        // opening the Costa Rica marker does the same.
        await page.evaluate((zoom) => (window as unknown as { __fakeMap: { setZoom(zoom: number): void } }).__fakeMap.setZoom(zoom), opening.zoom + 1);
        await page.waitForFunction(() => !document.querySelector(".landing-map")!.hasAttribute("data-stage"));
        await settled(page);
        const widened = (await mapFrame(page).boundingBox())!;
        assert.ok(Math.abs(widened.width - bodyBox.width) <= 1 && Math.abs(widened.x - bodyBox.x) <= 1, `zoomed in, the map fills its frame at ${where}`);
        assert.ok(Math.abs(Number(await mapFrame(page).getAttribute("data-map-zoom")) - (opening.zoom + 1)) < 0.01, "the visitor's zoom is kept");
        await page.evaluate((zoom) => (window as unknown as { __fakeMap: { setZoom(zoom: number): void } }).__fakeMap.setZoom(zoom), opening.zoom);
        await page.waitForFunction(() => document.querySelector(".landing-map")!.getAttribute("data-stage") === "world");
        await settled(page);
        assert.ok(Math.abs((await mapFrame(page).boundingBox())!.width - size.w) <= 1, "back at the world zoom, the world is staged again");
        await expand(page, phone ? "tap" : "click");
        assert.equal(await mapFrame(page).getAttribute("data-stage"), null);
        assert.ok(Math.abs((await mapFrame(page).boundingBox())!.width - bodyBox.width) <= 1, "the opened marker's view fills the frame");
      }
      await context.close();
    }
  }
});

test("map-world: after the marker opens, all five beaches have a clear button at every size (AC-04b)", { timeout: 150_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const sizes = [
    [LIVE_BUG, false], [DESKTOP, false], [{ width: 768, height: 1024 }, true], [{ width: 1024, height: 768 }, true],
    [PHONE, true], [{ width: 844, height: 390 }, true], [{ width: 320, height: 640 }, true],
  ] as const;
  for (const [viewport, touch] of sizes) {
    const page = await browser.newPage({ viewport, locale: "en-US", isMobile: touch, hasTouch: touch });
    page.setDefaultTimeout(8_000);
    await fakeGoogle(page);
    const clips = clipRequests(page);
    await page.goto(app, { waitUntil: "networkidle" });
    const where = `${viewport.width}x${viewport.height}`;
    // With the question card still there: one press shows all five from a tablet up; a narrow phone may
    // keep a smaller group that a second press opens (UI-SPEC 3.3).
    const presses = await reachEvery(page, LANDING_BEACH_IDS, touch ? "tap" : "click", `${where} with the question card`);
    assert.equal(await mapFrame(page).getAttribute("data-expanded"), "true");
    if (viewport.width >= 768) assert.ok(Object.values(presses).every((count) => count === 1), `${where}: all five after one press ${JSON.stringify(presses)}`);
    else assert.ok(Object.values(presses).every((count) => count <= 2), `${where}: at most two presses ${JSON.stringify(presses)}`);
    t.diagnostic(`${where}: presses per beach ${JSON.stringify(presses)}`);
    if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/expanded-${where}.png` });
    assert.equal(await mini(page).count(), 0, "opening the marker opens no player");
    assert.deepEqual(clips, []);
    await assertNoOverflow(page);
    await page.getByRole("button", { name: "List", exact: true }).click();
    assert.deepEqual(await page.locator(".landing-map-list button[data-beach]").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach"))), [...LANDING_BEACH_IDS]);
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await page.close();
  }
  // Opened by keyboard: focus goes on to the first beach, which does not open its player.
  const page = await browser.newPage({ viewport: LIVE_BUG, locale: "en-US" });
  await fakeGoogle(page);
  const clips = clipRequests(page);
  await page.goto(app, { waitUntil: "networkidle" });
  await notNow(page);
  await expand(page, "keyboard");
  await page.waitForFunction(() => document.activeElement?.matches("button.landing-map-pin[data-beach='tamarindo']"));
  await page.getByText("Showing 5 beaches.", { exact: true }).waitFor();
  await delay(600);
  assert.equal(await mini(page).count(), 0);
  assert.deepEqual(clips, []);
  await assertReachable(page, LANDING_BEACH_IDS, "1238x650 after Not now");
});

test("map-world: hover opens the mini-player on the pin, clicks keep it, and it never covers what matters", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic hover clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic second clip", 1);
  const page = await browser.newPage({ viewport: LIVE_BUG, locale: "en-US" });
  page.setDefaultTimeout(8_000);
  await fakeGoogle(page);
  const clips = clipRequests(page);
  await page.goto(app, { waitUntil: "networkidle" });
  await notNow(page);
  assert.ok(await active(page.getByRole("button", { name: "Use my location", exact: true })), "focus after Not now");
  await expand(page);
  // The marker went away under the pointer: a beach that slides under a still mouse is not chosen.
  await delay(500);
  assert.equal(await mini(page).count(), 0);

  for (const id of LANDING_BEACH_IDS) {
    // Every beach's player stays clear at the failing desktop size; the beaches without a clip show the empty card.
    await page.mouse.move(5, 5);
    await pin(page, id).click();
    await miniIs(page, (await pin(page, id).textContent())!.replace("✓", "").trim());
    await assertPlayerClear(page, id, `${id} at 1238x650`);
    if (id === "dominical" || id === "uvita") {
      await mini(page).locator("video").waitFor();
    } else {
      assert.equal(await mini(page).getAttribute("data-state"), "empty");
      await mini(page).getByText("No clips at this beach received Shakas in the past seven days.", { exact: true }).waitFor();
      assert.equal(await videos(page).count(), 0);
    }
    assert.equal(await mini(page).getByRole("link", { name: "Open this beach" }).getAttribute("href"), `/gallery?edit=1&beach=${id}`);
    await mini(page).getByRole("button", { name: "Close preview" }).click();
    await mini(page).waitFor({ state: "detached" });
    assert.ok(await active(pin(page, id)), "close returns focus to the beach");
  }
  assert.deepEqual([...new Set(clips)].sort(), [dominical, uvita].sort());

  // Hover: opens after the intent delay, plays muted without native controls, and says so once.
  await page.mouse.move(5, 5);
  await pin(page, "dominical").hover();
  await miniIs(page, "Playa Dominical", dominical);
  assert.deepEqual(await mini(page).locator("video").evaluate((element: HTMLVideoElement) => [element.muted, element.playsInline, element.controls, element.loop]),
    [true, true, false, false]);
  await page.locator(".landing-map p.visually-hidden[role=status]").filter({ hasText: "Preview of Playa Dominical" }).waitFor({ state: "attached" });
  await mini(page).getByRole("button", { name: "Unmute" }).waitFor();
  // Leaving pin and player closes it after the grace period, and the download stops.
  const first = await mini(page).locator("video").elementHandle();
  await page.mouse.move(200, 600);
  await mini(page).waitFor({ state: "detached" });
  assert.ok(first);
  assert.equal(await first.evaluate((element: HTMLVideoElement) => element.isConnected), false);

  // Hover, then a click keeps it; another pin's hover does not replace a kept player.
  await pin(page, "dominical").hover();
  await miniIs(page, "Playa Dominical", dominical);
  await pin(page, "dominical").click();
  await page.mouse.move(200, 600);
  await delay(600);
  await miniIs(page, "Playa Dominical", dominical);
  const kept = await mini(page).locator("video").elementHandle();
  await pin(page, "uvita").hover();
  await delay(400);
  await miniIs(page, "Playa Dominical", dominical);
  // A click on another pin switches: the first download is stopped before the second starts.
  await pin(page, "uvita").click();
  await miniIs(page, "Playa Chamon", uvita);
  assert.ok(kept);
  assert.deepEqual(await kept.evaluate((element: HTMLVideoElement) => [element.isConnected, element.hasAttribute("src")]), [false, false]);
  await assertPlayerClear(page, "uvita", "after switching");
  // Its neighbour stays reachable.
  await assertReachable(page, ["dominical"], "next to the Uvita player");
  // Escape with the mouse still on the pin: closed, focus on the pin, no reopen.
  await page.keyboard.press("Escape");
  await mini(page).waitFor({ state: "detached" });
  assert.ok(await active(pin(page, "uvita")));
  await delay(600);
  assert.equal(await mini(page).count(), 0);
  // A click outside closes a kept player.
  await pin(page, "uvita").click();
  await miniIs(page, "Playa Chamon", uvita);
  await page.mouse.click(200, 600);
  await mini(page).waitFor({ state: "detached" });
  // The wheel over the player does not zoom the map.
  await pin(page, "uvita").click();
  await miniIs(page, "Playa Chamon", uvita);
  const zoomBefore = await mapFrame(page).getAttribute("data-map-zoom");
  await mini(page).hover();
  await page.mouse.wheel(0, 200);
  assert.equal(await mapFrame(page).getAttribute("data-map-zoom"), zoomBefore);
  if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/desktop-mini-player.png` });
});

test("map-world: keyboard dwell, Enter, tab order through the player, and reduced motion", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic keyboard clip", 30);
  const page = await browser.newPage({ viewport: LIVE_BUG, locale: "en-US", reducedMotion: "reduce" });
  page.setDefaultTimeout(8_000);
  await fakeGoogle(page);
  const clips = clipRequests(page);
  await page.goto(app, { waitUntil: "networkidle" });
  await settled(page);
  // Tab order: hint, Map/List, the question card, then the marker.
  await page.locator("#landing-beaches-heading").focus();
  const order: string[] = [];
  for (let presses = 0; presses < 8 && !(await active(cluster(page))); presses++) {
    await page.keyboard.press("Tab");
    order.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim() || ""));
  }
  assert.deepEqual(order.slice(-5), ["Map", "List", "Allow location check", "Not now", "Costa Rica, 5 beaches. Press to zoom in."]);
  // Reduced motion: the camera jumps, with no flight.
  const before = (await mapsState(page)).cameras.length;
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.matches("button.landing-map-pin"));
  assert.equal((await mapsState(page)).cameras.length - before, 1, "one camera move, no animation");
  // Quick Tabs request no clip; a 300 ms rest opens the player and keeps focus on the beach.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.ok(await active(pin(page, "dominical")));
  await miniIs(page, "Playa Dominical", dominical);
  assert.ok(await active(pin(page, "dominical")));
  assert.deepEqual(clips, [dominical]);
  // Reduced motion: no autoplay, a play button.
  assert.equal(await mini(page).getAttribute("data-state"), "paused");
  assert.equal(await mini(page).locator("video").evaluate((element: HTMLVideoElement) => element.paused && !element.autoplay), true);
  // Enter pins it and moves focus to its heading; Tab goes through its controls to the next beach.
  await page.keyboard.press("Enter");
  assert.ok(await active(miniTitle(page)));
  const names: string[] = [];
  for (let presses = 0; presses < 5; presses++) {
    await page.keyboard.press("Tab");
    names.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim() || ""));
  }
  assert.deepEqual(names.slice(0, 4), ["Play clip", "Unmute", "Open this beach", "Close preview"]);
  assert.match(names[4], /^Playa Chamon/);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Close preview");
  for (let presses = 0; presses < 3; presses++) await page.keyboard.press("Shift+Tab");
  const playing = await sawState(page, "playing");
  await page.keyboard.press("Space");
  await playing();
  assert.equal(await mini(page).getByRole("button", { name: "Pause" }).count(), 1);
  await mini(page).getByRole("button", { name: "Unmute" }).focus();
  await page.keyboard.press("Enter");
  assert.equal(await mini(page).locator("video").evaluate((element: HTMLVideoElement) => element.muted), false);
  assert.equal(await mini(page).getByRole("button", { name: "Mute" }).count(), 1);
  // Escape from inside: closed, focus on the beach, which does not reopen.
  await page.keyboard.press("Escape");
  await mini(page).waitFor({ state: "detached" });
  assert.ok(await active(pin(page, "dominical")));
  await delay(600);
  assert.equal(await mini(page).count(), 0);
  // Focus that leaves beach and player closes it.
  await page.keyboard.press("Enter");
  await miniIs(page, "Playa Dominical", dominical);
  await page.locator("#landing-beaches-heading").focus();
  await mini(page).waitFor({ state: "detached" });
});

test("map-world: on a phone a tap opens the player, the idle card steps aside only when needed, and the language can change", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic phone clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic phone neighbour", 1);
  for (const viewport of [PHONE, { width: 320, height: 640 }]) {
    const page = await newMobilePage(browser, viewport);
    await fakeGoogle(page);
    await page.goto(app, { waitUntil: "networkidle" });
    await expand(page, "tap");
    const where = `${viewport.width}px`;
    const asked = () => page.evaluate(() => sessionStorage.getItem("beachhero.location-question"));
    // Page positions (not affected by scrolling) of the map and of what follows it.
    const layout = () => page.evaluate(() => [document.querySelector(".landing-map")!.getBoundingClientRect().top + scrollY,
      document.querySelector(".landing-map-options")!.getBoundingClientRect().top + scrollY]);
    const before = await layout();
    await showBeach(page, "dominical", "tap");
    for (const [id, beach, clip] of [["dominical", "Playa Dominical", dominical], ["uvita", "Playa Chamon", uvita]] as const) {
      // On a phone the open player may sit over a neighbour when neither side is free: close it first.
      if (await mini(page).count()) { await mini(page).getByRole("button", { name: "Close preview" }).tap(); await mini(page).waitFor({ state: "detached" }); await settled(page); }
      await pin(page, id).tap();
      await miniIs(page, beach, clip);
      // AC-46 is set at 390 px; at 320 px the player only has to stay on the map and off the question card.
      const boxes = viewport === PHONE ? await assertPlayerClear(page, id, `${id} at ${where}`) : await mapBoxes(page);
      const frame = boxes.frame;
      assert.ok(boxes.player!.right - boxes.player!.left <= Math.min(320, 0.8 * (frame.right - frame.left)) + 0.5, "at most 80 % of the map and 320 px wide");
      // The question card is either clear of the player or hidden while it is open, never covered.
      const card = question(page);
      if (await card.count()) {
        const cardBox = (await card.boundingBox())!;
        assert.ok(boxes.player!.bottom <= cardBox.y || boxes.player!.top >= cardBox.y + cardBox.height, "the player does not cover the question card");
      } else {
        assert.equal(await page.locator(".landing-ask[hidden], .landing-ask[data-aside]").count(), 1, `the idle card is hidden, not removed (${where})`);
      }
      assert.equal(await asked(), null, "hiding the card does not answer it");
      assert.deepEqual(await layout(), before, "no layout shift");
    }
    // A second tap on the open beach closes it, and the card comes back unless the opened beaches keep
    // it aside on this narrow map.
    await pin(page, "uvita").tap();
    await mini(page).waitFor({ state: "detached" });
    await settled(page);
    if (await page.locator(".landing-ask[hidden]").count()) assert.equal(await question(page).count(), 0, "a hidden card is out of the accessibility tree");
    else await question(page).waitFor();
    assert.equal(await asked(), null);
    assert.deepEqual(await layout(), before);
    if (viewport === PHONE) {
      await pin(page, "uvita").tap();
      await miniIs(page, "Playa Chamon", uvita);
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/phone-mini-player.png` });
      // A tap outside the map (here the language switch) closes it; in Spanish it speaks Spanish.
      await page.getByRole("button", { name: "Español", exact: true }).tap();
      await page.waitForFunction(() => document.documentElement.lang === "es-CR");
      await mini(page).waitFor({ state: "detached" });
      await settled(page);
      await pin(page, "uvita").tap();
      await miniIs(page, "Playa Chamon", uvita);
      assert.equal(await miniTitle(page).getAttribute("aria-label"), "Vista previa de Playa Chamon");
      assert.equal(await mini(page).getByRole("button", { name: "Cerrar la vista previa" }).count(), 1);
      assert.equal(await mini(page).getByRole("link", { name: "Abrir esta playa" }).count(), 1);
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/phone-mini-player-es.png` });
      await page.getByRole("button", { name: "English", exact: true }).tap();
      await page.waitForFunction(() => document.documentElement.lang === "en");
      await mini(page).waitFor({ state: "detached" });
      await settled(page);
      await showBeach(page, "tamarindo", "tap");
      await pin(page, "tamarindo").tap();
      await mini(page).getByText(/No clips at this beach received Shakas/).waitFor();
      assert.equal(await videos(page).count(), 0);
      await assertPlayerClear(page, "tamarindo", "empty Tamarindo");
    }
    await assertNoOverflow(page);
    await page.close();
  }
});

test("map-world: a drag or a pinch keeps the player on its pin, a tap outside closes it, and a pin that leaves takes its video down", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const clip = await fixtures.publish("dominical", "Synthetic gesture clip", 30);
  const page = await newMobilePage(browser, PHONE);
  await fakeGoogle(page);
  await page.goto(app, { waitUntil: "networkidle" });
  await expand(page, "tap");
  await showBeach(page, "dominical", "tap");
  await pin(page, "dominical").tap();
  await miniIs(page, "Playa Dominical", clip);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
  // A point on the bare map: not the player, a beach, a marker or a card.
  const bare = await page.evaluate(() => {
    const frame = document.querySelector(".landing-map")!.getBoundingClientRect();
    for (let y = frame.bottom - 60; y > frame.top + 20; y -= 10) for (let x = frame.left + 20; x < frame.right - 80; x += 10) {
      const hit = document.elementFromPoint(x, y);
      if (hit && hit.closest(".landing-map") && !hit.closest("[data-mini-player], button, .landing-top, .landing-side") && y > 0 && y < innerHeight) return { x, y };
    }
    return null;
  });
  assert.ok(bare, "a bare point on the map");
  // The player's and its beach dot's places on the map (page scrolling moves both together).
  const box = async () => { const boxes = await mapBoxes(page); return { y: boxes.player!.top - boxes.frame.top, dot: boxes.buttons.dominical.dot.y - boxes.frame.top }; };

  // A one-finger drag (Google moves the picture with it): the player stays and follows its pin.
  const start = await box();
  await touch("touchStart", [bare]);
  for (const step of [10, 20, 30]) {
    await touch("touchMove", [{ x: bare.x, y: bare.y + step }]);
    await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(0, 10));
  }
  await touch("touchEnd", []);
  await assertPlayerClear(page, "dominical", "after a drag");
  const moved = await box();
  // Its beach moved with the finger and the player is still on it (above or below, its pointer on the dot).
  assert.ok(Math.abs(moved.dot - start.dot - 30) <= 1, `the beach moved with the drag ${JSON.stringify([start, moved])}`);
  // A pinch (two fingers) and a mouse drag do not close it either.
  await touch("touchStart", [bare, { x: bare.x + 40, y: bare.y - 40 }]);
  await touch("touchMove", [{ x: bare.x - 10, y: bare.y + 10 }, { x: bare.x + 50, y: bare.y - 50 }]);
  await touch("touchEnd", []);
  await page.mouse.move(bare.x, bare.y);
  await page.mouse.down();
  await page.mouse.move(bare.x + 30, bare.y, { steps: 3 });
  await page.mouse.up();
  await delay(200);
  assert.equal(await mini(page).count(), 1, "a pan or pinch keeps the player open");
  // A finished tap outside closes it.
  await touch("touchStart", [bare]);
  await touch("touchEnd", []);
  await mini(page).waitFor({ state: "detached" });
  // A map that moved to make room for the player moves back once it closes.
  await settled(page);

  // Open again, then the pin leaves the map: the player closes and its video drops its source (AC-37).
  await pin(page, "dominical").tap();
  await miniIs(page, "Playa Dominical", clip);
  const element = await videos(page).first().elementHandle();
  await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(0, 2_000));
  await mini(page).waitFor({ state: "detached" });
  assert.deepEqual(await element!.evaluate((video: HTMLVideoElement) => ({ connected: video.isConnected, src: video.getAttribute("src"), network: video.networkState, paused: video.paused })),
    { connected: false, src: null, network: 0, paused: true });
  assert.equal(await videos(page).count(), 0);

  // No room on screen for the player (only the top of the map is in view, its beach below the fold): Enter
  // brings the map into view and the player opens there, clear of the zoom buttons and the cards; it never
  // hangs off the visible map in the meantime.
  await page.reload({ waitUntil: "networkidle" });
  await expand(page, "tap");
  await showBeach(page, "dominical", "tap");
  await settled(page);
  await mapFrame(page).evaluate((frame) => window.scrollTo({ top: frame.getBoundingClientRect().top + scrollY - innerHeight + 100, behavior: "instant" }));
  await pin(page, "dominical").evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => { const frame = document.querySelector(".landing-map")!.getBoundingClientRect(); return frame.top >= -1 && frame.bottom <= innerHeight + 1; });
  await assertPlayerClear(page, "dominical", "after Enter below the fold");
});

test("map-world: Allow near the Osa coast frames the beaches found, with cards and no clip until a tap", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const id = await fixtures.publish("dominical", "Synthetic location match clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic Uvita match clip", 1);
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]] as const) {
    const page = phone ? await newMobilePage(browser, viewport) : await browser.newPage({ viewport, locale: "en-US" });
    page.setDefaultTimeout(8_000);
    await fakeGoogle(page);
    const near = { latitude: 9.251234567, longitude: -83.864321987, accuracy: 25 };
    const far = { latitude: 48.862345671, longitude: 2.352345679, accuracy: 25 };
    const location = await locationFixture(page, near, far);
    const requests: { url: string; method: string; content: string }[] = [];
    const readings = new Set([...Object.values(near), ...Object.values(far)].filter((value) => value !== 25).map(String));
    page.on("request", (request) => requests.push({ url: request.url(), method: request.method(), content: JSON.stringify([request.headers(), request.postData()]) }));
    await page.goto(app, { waitUntil: "networkidle" });
    await settled(page);
    const locate = page.getByRole("button", { name: "Use my location", exact: true });
    await question(page).getByRole("button", { name: "Allow location check" }).click();
    await bar(page).filter({ hasText: "Showing Playa Dominical and Playa Chamon, near you." }).waitFor();
    assert.equal(await location.calls(), 1);
    assert.equal(await question(page).count(), 0);
    assert.ok(await active(locate), "focus on Use my location");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("beachhero.location-question")), "1");
    await settled(page);
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "area");
    assert.equal(await mapFrame(page).getAttribute("data-centered-beach"), "dominical");
    await assertReachable(page, ["dominical", "uvita"], `near, ${viewport.width}px`);
    assert.deepEqual(await page.locator("[data-nearby]").evaluateAll((cards) => cards.map((card) => card.getAttribute("data-nearby"))), ["dominical", "uvita"]);
    assert.match(await pin(page, "dominical").getAttribute("aria-label") ?? "", /Near you/);
    // D1: no clip until a tap.
    assert.equal(await videos(page).count(), 0);
    assert.ok(!requests.some(({ url }) => url.includes("/api/landing-clip/") || new URL(url).searchParams.has("beach")));
    if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/near-${viewport.width}.png` });
    // A card's Play clip opens that beach's player on its pin; each neighbour stays reachable.
    const playing = await sawState(page, "playing");
    await page.locator("[data-nearby='dominical']").getByRole("button", { name: "Play clip", exact: true }).click();
    await miniIs(page, "Playa Dominical", id);
    await playing();
    await assertPlayerClear(page, "dominical", `near, ${viewport.width}px`);
    // AC-46 at both sizes: the neighbour stays directly reachable while the player is open (on a phone the
    // result bar steps aside, and the map moves once if it must), and a tap on it switches straight over.
    await assertReachable(page, ["uvita"], `with Dominical open, ${viewport.width}px`);
    if (phone) {
      assert.equal(await page.locator(".landing-bar").getAttribute("data-aside"), "true", "on a phone the result bar makes room");
      await pin(page, "uvita").tap();
    } else await pin(page, "uvita").click();
    await miniIs(page, "Playa Chamon", uvita);
    await assertPlayerClear(page, "uvita", `near, ${viewport.width}px`);
    await assertReachable(page, ["dominical"], `with Uvita open, ${viewport.width}px`);
    if (phone) {
      // Back from Uvita to Dominical directly, then the bar and the map are as they were once it closes.
      await pin(page, "dominical").tap();
      await miniIs(page, "Playa Dominical", id);
      await assertPlayerClear(page, "dominical", `near again, ${viewport.width}px`);
      await assertReachable(page, ["uvita"], `with Dominical open again, ${viewport.width}px`);
    }
    // Escape closes the player first, then the message, back to the world.
    await page.keyboard.press("Escape");
    await mini(page).waitFor({ state: "detached" });
    // The bar is back, and the map with it: both beaches clear of it again.
    assert.equal(await page.locator(".landing-bar[data-aside]").count(), 0);
    await settled(page);
    await assertReachable(page, ["dominical", "uvita"], `after the player closed, ${viewport.width}px`);
    await page.keyboard.press("Escape");
    await bar(page).filter({ hasText: /near you/ }).waitFor({ state: "detached" });
    await settled(page);
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world");
    assert.equal(await cluster(page).count(), 1);

    // Far: straight to the Osa coast with its message; "Show all beaches" returns to the marker.
    await location.mode("far");
    await locate.click();
    await bar(page).filter({ hasText: "No BeachHero beach within 50 km of you yet. Showing the Osa coast, Costa Rica." }).waitFor();
    await settled(page);
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "osa");
    await assertReachable(page, ["dominical", "uvita"], `Osa coast, ${viewport.width}px`);
    assert.equal(await page.locator("[data-nearby]").count(), 0);
    if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/far-osa-${viewport.width}.png` });
    const showAll = page.getByRole("button", { name: "Show all beaches", exact: true });
    const target = (await showAll.boundingBox())!;
    assert.ok(target.height >= 44 && target.width >= 44);
    await showAll.click();
    await page.waitForFunction(() => document.activeElement?.matches("button.landing-cluster"));
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world");
    assert.equal(await bar(page).textContent(), "");

    // Failures stay on the world view with their message; no beach is chosen, no clip loads.
    for (const [index, [mode, expected]] of Object.entries({ denied: /blocked for this site/, timeout: /took too long/,
      unavailable: /location is unavailable/, imprecise: /too imprecise/ }).entries()) {
      await location.mode(mode);
      await locate.click();
      await bar(page).filter({ hasText: expected }).waitFor();
      assert.equal(await page.locator(".landing-bar").getAttribute("data-tone"), "failure");
      assert.equal(await location.calls(), index + 3);
      assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world");
      assert.equal(await videos(page).count(), 0);
    }
    // Coordinates never leave the device: no request or storage carries them.
    assert.ok(requests.every(({ url, method }) => (new URL(url).origin === app || new URL(url).origin === "https://maps.googleapis.com") && method === "GET"));
    assert.equal(await page.evaluate(async () => (await indexedDB.databases()).length), 0);
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.cookie]));
    for (const reading of readings) assert.ok(!storage.includes(reading) && !requests.some(({ url, content }) => url.includes(reading) || content.includes(reading)),
      "Coordinates must stay on the device");
    // The answer lasts for the tab: no card after a reload, and no location call.
    await page.reload({ waitUntil: "networkidle" });
    await settled(page);
    assert.equal(await question(page).count(), 0);
    assert.equal(await location.calls(), 0);
    await page.close();
  }
});

// The surf beaches with no clips (src/data/surf-spots): drawn by the page from its own bundle, quiet markers
// under the beach labels from the coast zoom on, a tap opens an honest card, and the List view names them all.
test("map-world: surf beaches without clips show from the coast zoom, open an honest card, and are all in the list", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const spots = (page: Page) => page.locator(".landing-spot, .landing-spot-cluster");
  const card = (page: Page) => page.locator(".landing-spot-card");
  const camera = (page: Page, center: { lat: number; lng: number }, zoom: number) => page.evaluate(([at, level]) =>
    (window as unknown as { __fakeMap: { moveCamera(camera: unknown): void } }).__fakeMap.moveCamera({ center: at, zoom: level }), [center, zoom] as const);
  const esterillos = SURF_SPOTS.find(({ id }) => id === "playa-esterillos-oeste-w1086829186")!;
  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]] as const) {
    const page = phone ? await newMobilePage(browser, viewport) : await browser.newPage({ viewport, locale: "en-US" });
    page.setDefaultTimeout(8_000);
    await fakeGoogle(page);
    const clips = clipRequests(page);
    await page.goto(app, { waitUntil: "networkidle" });
    await settled(page);
    const where = `${viewport.width}px`;
    // The whole world: no spot markers, only the one Costa Rica marker.
    assert.equal(await spots(page).count(), 0, `${where}: no spots at world zoom`);
    const sent: string[] = [];
    page.on("request", (request) => { if (new URL(request.url()).origin === new URL(app).origin) sent.push(request.url()); });

    // Close in on a surf beach: its own marker, out of the Tab order, a 44 px target with a full name.
    await camera(page, esterillos.position, 12);
    const dot = page.locator(`button.landing-spot[data-spot="${esterillos.id}"]`);
    await dot.waitFor();
    assert.equal(await dot.getAttribute("tabindex"), "-1");
    assert.equal(await dot.getAttribute("aria-label"), "Playa Esterillos Oeste, surf beach, no BeachHero clips yet");
    const box = (await dot.boundingBox())!;
    assert.ok(box.width >= 44 && box.height >= 44, `${where}: 44 px target`);
    if (phone) await dot.tap(); else await dot.click();
    await card(page).waitFor();
    assert.equal(await card(page).getByRole("heading", { level: 3 }).textContent(), "Playa Esterillos Oeste");
    const text = await card(page).textContent() ?? "";
    assert.match(text, /Parrita, Puntarenas/);
    assert.match(text, /No BeachHero clips here yet\./);
    assert.match(text, /Approximate position from © OpenStreetMap contributors/);
    // Honest: nothing to play, rate or upload here.
    assert.equal(await card(page).locator("video, a[href*='gallery'], a[href*='media']").count(), 0);
    assert.deepEqual(await card(page).getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), ["Close Playa Esterillos Oeste"]);
    await page.keyboard.press("Escape");
    await card(page).waitFor({ state: "detached" });
    if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/spots-${where}.png` });

    // Farther out they crowd: counted groups, each spot in one marker, and a group zooms in.
    await camera(page, { lat: 9.7, lng: -84.9 }, 7);
    await page.locator(".landing-spot-cluster").first().waitFor();
    const shown = await spots(page).evaluateAll((elements) => elements.flatMap((element) => (element.getAttribute("data-spots") ?? element.getAttribute("data-spot") ?? "").split(" ")));
    assert.equal(new Set(shown).size, shown.length, `${where}: no spot twice`);
    assert.ok(shown.every((id) => SURF_SPOTS.some((spot) => spot.id === id)));
    // A BeachHero beach's pin and label stay on top of the surf beach groups; the one tapped is one no pin covers.
    const open = await page.locator(".landing-spot-cluster").evaluateAll((groups) => groups.findIndex((group) => {
      const box = group.getBoundingClientRect();
      group.scrollIntoView({ block: "nearest" });
      const at = group.getBoundingClientRect();
      return box.width > 0 && document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)?.closest(".landing-spot-cluster") === group;
    }));
    assert.ok(open >= 0, `${where}: a surf beach group no beach pin covers`);
    const group = page.locator(".landing-spot-cluster").nth(open);
    const count = Number(await group.textContent());
    assert.match(await group.getAttribute("aria-label") ?? "", new RegExp(`^${count} surf beaches with no BeachHero clips yet: zoom in$`));
    if (phone) await group.tap(); else await group.click();
    await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 9);

    // The list names every one, with its canton and province; the five beach buttons are unchanged.
    await page.getByRole("button", { name: "List", exact: true }).click();
    assert.equal(await page.locator(".landing-map-list button[data-beach]").count(), 5);
    assert.equal(await page.locator(".landing-spot-list button.landing-spot-show").count(), SURF_SPOTS.length, "each surf beach opens from the List");
    assert.deepEqual(await page.locator(".landing-spot-list li[data-spot]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-spot"))), SURF_SPOTS.map(({ id }) => id));
    assert.match(await page.locator(".landing-spot-list").textContent() ?? "", /Playa Esterillos Oeste Parrita, Puntarenas/);
    assert.equal(await page.locator(".landing-map-credit a[href='https://opendatacommons.org/licenses/odbl/1-0/']").textContent(), "Open Database License");
    await assertNoOverflow(page);
    // Showing spots asked the server for nothing and loaded no clip.
    assert.deepEqual(sent, []);
    assert.deepEqual(clips, []);
    await page.close();
  }
});

// With a player open on a narrow map, the result bar may hide its message, never "Show all beaches" or its
// dismiss button: both visible, on top at their middle, and clear of the player (AC-04c, AC-46).
async function assertBarButtons(page: Page, locale: "en" | "es-CR", id: string, where: string) {
  const showAll = page.locator(".landing-bar .landing-show-all");
  const dismiss = page.locator(".landing-bar .landing-bar-dismiss");
  // (A page scrolled past the top of the map hides them the ordinary way: scrolled back, they are there.)
  await page.locator(".landing-bar").scrollIntoViewIfNeeded();
  await assertPlayerClear(page, id, `${where}, bar in view`);
  assert.equal(await showAll.textContent(), locale === "en" ? "Show all beaches" : "Ver todas las playas");
  const player = (await mini(page).boundingBox())!;
  for (const [label, button] of [["Show all beaches", showAll], ["dismiss", dismiss]] as const) {
    const box = (await button.boundingBox())!;
    const state = await button.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { visible: getComputedStyle(element).visibility === "visible", top: element.contains(hit),
        detail: `y ${Math.round(rect.y)} of ${innerHeight}, hit ${hit?.className ?? "none"}` };
    });
    assert.ok(state.visible && state.top, `${label} visible and on top with the player open, ${where}: ${state.detail}`);
    assert.ok(box.width >= 44 && box.height >= 44, `${label} keeps a 44 px target, ${where}`);
    assert.ok(!(box.x < player.x + player.width && player.x < box.x + box.width && box.y < player.y + player.height && player.y < box.y + box.height),
      `the player does not cover ${label}, ${where}`);
  }
}

test("map-world: near Dominical on a narrow phone, in either language, each beach found keeps its own button and its player", { timeout: 150_000 }, async (t) => {
  // Real Google at 390 px (a 339 px map beside a classic scrollbar) showed Dominical and Uvita as one marker
  // and the card's Play opened nothing: Spanish "Cerca de usted" tags left Uvita's label no room. The near
  // view's beaches now never merge; crowded tags leave the map's labels (cards and names keep them).
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic narrow near clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic narrow Uvita clip", 1);
  const touch = await launchTestBrowser(t);
  const classic = await launchTestBrowser(t, { scrollbars: true });
  for (const locale of ["en", "es-CR"] as const) {
    for (const [browser, width, phone] of [[touch, 390, true], [classic, 390, false], [touch, 360, true], [touch, 320, true]] as const) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, locale: "en-US", isMobile: phone, hasTouch: phone });
      if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await fakeGoogle(page);
      await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
      const clips = clipRequests(page);
      await page.goto(app, { waitUntil: "networkidle" });
      await settled(page);
      await page.locator(".landing-ask").getByRole("button", { name: locale === "en" ? "Allow location check" : "Permitir la verificación de ubicación" }).click();
      // At the near view's zoom, not still on the world view the flight starts from.
      await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-map-view") === "area"
        && Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
      await settled(page);
      const where = `${locale} ${width}px${phone ? "" : " with a scrollbar"} (map ${Math.round((await mapFrame(page).boundingBox())!.width)} px)`;
      assert.equal(await page.locator(".landing-map .landing-cluster").count(), 0, `no marker groups the beaches found, ${where}`);
      await assertReachable(page, ["dominical", "uvita"], `near, ${where}`);
      assert.match(await pin(page, "uvita").getAttribute("aria-label") ?? "", locale === "en" ? /Near you/ : /Cerca de usted/);
      assert.deepEqual(clips, [], "no clip before a choice");
      const press = (id: string) => phone ? pin(page, id).tap() : pin(page, id).click();
      await page.locator("[data-nearby='dominical']").getByRole("button", { name: locale === "en" ? "Play clip" : "Reproducir video", exact: true }).click();
      await miniIs(page, "Playa Dominical", dominical);
      await assertPlayerClear(page, "dominical", where);
      await assertReachable(page, ["uvita"], `with Dominical open, ${where}`);
      await assertBarButtons(page, locale, "dominical", where);
      await press("uvita");
      await miniIs(page, "Playa Chamon", uvita);
      await assertPlayerClear(page, "uvita", where);
      await assertBarButtons(page, locale, "uvita", where);
      if (width >= 339) {
        // AC-46 (set at 390 px): each neighbour stays reachable while the other's player is open.
        await assertReachable(page, ["dominical"], `with Uvita open, ${where}`);
        // Back to Dominical with the top of the map scrolled away: the map comes into view again for it.
        await mapFrame(page).evaluate((frame) => window.scrollBy({ top: frame.getBoundingClientRect().top + 150, behavior: "instant" }));
        await press("dominical");
        await miniIs(page, "Playa Dominical", dominical);
        await assertReachable(page, ["uvita"], `with Dominical open again, ${where}`);
        await assertBarButtons(page, locale, "dominical", where);
      } else {
        // 320 px: the map may move Dominical out for Uvita's player (AC-04b exempts it); closing brings both back.
        await page.keyboard.press("Escape");
        await mini(page).waitFor({ state: "detached" });
        await settled(page);
        await assertReachable(page, ["dominical", "uvita"], `after closing, ${where}`);
        await press("dominical");
        await miniIs(page, "Playa Dominical", dominical);
      }
      // Both keyboard reachable with the player open: focus goes to each, and it stays visible.
      for (const button of await page.locator(".landing-bar button").all()) {
        await button.focus();
        assert.ok(await button.evaluate((element) => document.activeElement === element && getComputedStyle(element).visibility === "visible"), `bar button focusable, ${where}`);
      }
      t.diagnostic(`near ${where}: two buttons, card Play, Uvita and back${width >= 339 ? "" : " (after closing)"}, bar buttons kept`);
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/near-${locale}-${width}${phone ? "" : "-scrollbar"}.png` });
      await context.close();
    }
  }
});

test("map-world: keyboard focus after Allow, dismiss and closing a player stays on screen and on its beach", { timeout: 240_000 }, async (t) => {
  // WCAG 2.4.7 and 2.4.3, AC-11, AC-25, AC-33: the control the keyboard lands on is in view once the layout
  // has changed, and closing a player gives focus back to its beach even when the map re-lays out.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic focus clip", 30);
  const browser = await launchTestBrowser(t);
  const inView = (page: Page) => page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const box = element?.getBoundingClientRect();
    // (Scrolled into view "nearest", its edge lands on the viewport's: a fractional pixel either way.)
    return { name: element?.textContent?.trim() ?? "", visible: Boolean(box && box.top >= -1 && box.bottom <= innerHeight + 1 && box.height > 0),
      box: box ? `${Math.round(box.top)}..${Math.round(box.bottom)} of ${innerHeight}` : "" };
  });
  for (const locale of ["en", "es-CR"] as const) for (const width of [320, 390]) for (const motion of ["reduce", "no-preference"] as const) {
    const where = `${locale} ${width}px ${motion}`;
    const words = locale === "en" ? { locate: "Use my location", allow: "Allow location check" }
      : { locate: "Usar mi ubicación", allow: "Permitir la verificación de ubicación" };
    for (const mode of ["near", "far"] as const) {
      const context = await browser.newContext({ viewport: { width, height: width === 320 ? 640 : 844 }, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: motion });
      if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await fakeGoogle(page);
      const location = await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
      await page.goto(app, { waitUntil: "networkidle" });
      await location.mode(mode);
      await settled(page);
      // Allow from the keyboard: focus lands on "Use my location" (AC-11), in view once the result is laid out.
      await page.locator(".landing-ask").getByRole("button", { name: words.allow }).focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction((view) => document.querySelector(".landing-map")?.getAttribute("data-map-view") === view, mode === "near" ? "area" : "osa");
      await settled(page);
      await delay(300);
      let focus = await inView(page);
      assert.equal(focus.name, words.locate, `focus on Use my location after Allow, ${mode}, ${where}`);
      assert.ok(focus.visible, `Use my location in view after Allow, ${mode}, ${where}: ${focus.box}`);
      if (mode === "far") {
        // Osa: Dominical's player from the keyboard, then Escape: focus back on Dominical, which stays closed.
        await pin(page, "dominical").focus();
        await page.keyboard.press("Enter");
        await miniIs(page, "Playa Dominical", dominical);
        await page.keyboard.press("Escape");
        await mini(page).waitFor({ state: "detached" });
        await settled(page);
        await delay(800);
        assert.ok(await pin(page, "dominical").evaluate((button) => document.activeElement === button), `focus back on Playa Dominical, ${where}`);
        assert.equal(await mini(page).count(), 0, `the player does not reopen, ${where}`);
      }
      // Dismissing the location message from the keyboard: focus on "Use my location", in view.
      await page.locator(".landing-bar-dismiss").focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-map-view") === "world");
      await settled(page);
      await delay(300);
      focus = await inView(page);
      assert.equal(focus.name, words.locate, `focus on Use my location after dismiss, ${mode}, ${where}`);
      assert.ok(focus.visible, `Use my location in view after dismiss, ${mode}, ${where}: ${focus.box}`);
      await context.close();
    }
    t.diagnostic(`focus ${where}: Allow (near, far), Osa close, dismiss`);
  }
});

test("map-world: closing a beach's player or preview from the keyboard brings its beach back into view", { timeout: 300_000 }, async (t) => {
  // The main 3d6d330 accessibility run (evidence/main-3d6d330/a11y): on a phone, Enter on Playa Dominical,
  // then Close (or Escape) gave focus back to the beach while it sat above the viewport (WCAG 2.4.7, 2.4.11).
  // Focus returns without scrolling while the layout changes, then the beach is scrolled into view once.
  // At 320 x 568 the same run found Enter on Playa Dominical opening nothing: the map's one move for the
  // player pushed Dominical's dot off the map, so its button and the player closed and focus fell to the page.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic return clip", 30);
  const browser = await launchTestBrowser(t);
  const look = (element: Locator) => element.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return { focused: document.activeElement === node, visible: box.top >= -1 && box.bottom <= innerHeight + 1 && box.height > 0,
      hit: Boolean(hit && node.contains(hit)), box: `${Math.round(box.top)}..${Math.round(box.bottom)} of ${innerHeight}, scrolled ${Math.round(scrollY)}` };
  });
  const failures: string[] = [];
  for (const locale of ["en", "es-CR"] as const) for (const [width, height] of [[320, 568], [390, 844]] as const) for (const motion of ["reduce", "no-preference"] as const) {
    const where = `${locale} ${width}x${height} ${motion}`;
    const words = locale === "en" ? { notNow: "Not now", list: "List", close: "Close beach preview" }
      : { notNow: "Ahora no", list: "Lista", close: "Cerrar la vista previa de la playa" };
    const context = await browser.newContext({ viewport: { width, height }, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: motion });
    if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    try {
      await fakeGoogle(page);
      await page.goto(app, { waitUntil: "networkidle" });
      await question(page, locale === "en" ? undefined : "¿Mostrar videos cerca de usted?").getByRole("button", { name: words.notNow }).click();
      await expand(page, "keyboard");
      await showBeach(page, "dominical", "click");
      const back = async (element: Locator, how: string) => {
        await settled(page);
        await delay(800);
        const state = await look(element);
        assert.ok(state.focused, `focus back on Playa Dominical after ${how}, ${where}`);
        assert.ok(state.visible && state.hit, `Playa Dominical in view and on top after ${how}, ${where}: ${state.box}`);
        assert.equal(await mini(page).count(), 0, `nothing reopens after ${how}, ${where}`);
      };
      // The map: Enter on the beach opens its player; Close, or Escape from the player's link, closes it.
      for (const how of ["Close", "Escape"] as const) {
        await pin(page, "dominical").focus();
        await page.keyboard.press("Enter");
        await miniIs(page, "Playa Dominical", dominical);
        await mini(page).locator(how === "Close" ? ".landing-mini-close" : ".landing-mini-open").focus();
        await page.keyboard.press(how === "Close" ? "Enter" : "Escape");
        await mini(page).waitFor({ state: "detached" });
        await back(pin(page, "dominical"), `the player's ${how}`);
      }
      // The list: Enter on the beach opens its preview below the list; Close, or Escape from a preview link.
      await page.getByRole("button", { name: words.list, exact: true }).click();
      for (const how of ["Close", "Escape"] as const) {
        await listBeach(page, "dominical").focus();
        await page.keyboard.press("Enter");
        await name(page).filter({ hasText: "Playa Dominical" }).waitFor();
        if (how === "Close") await panel(page).getByRole("button", { name: words.close }).focus();
        else await panel(page).locator(".landing-preview-links a").first().focus();
        await page.keyboard.press(how === "Close" ? "Enter" : "Escape");
        await panel(page).getByRole("button", { name: words.close }).waitFor({ state: "detached" });
        await delay(800);
        const state = await look(listBeach(page, "dominical"));
        assert.ok(state.focused, `focus back on the list's Playa Dominical after the preview's ${how}, ${where}`);
        assert.ok(state.visible && state.hit, `the list's Playa Dominical in view after the preview's ${how}, ${where}: ${state.box}`);
      }
      t.diagnostic(`return ${where}: player Close and Escape, preview Close and Escape`);
    } catch (error) {
      failures.push(`${where}: ${(error as Error).message.split("\n")[0]}`);
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/return-${where.replace(/\W+/g, "-")}.png` });
    }
    await context.close();
  }
  assert.deepEqual(failures, []);
});

test("map-world: switching straight back to a beach whose player moved the map, it may move the map again",{ timeout: 90_000 }, async (t) => {
  // Found by the evidence run on 139a6f6/2d0e5a8 (Playwright's default headless shell, 390 px with a scrollbar,
  // the map's top 186 px down): Dominical's player moved the map once, Uvita's needed no move, and back on
  // Dominical the move counted as used, so the player went below Dominical, over Uvita's button. That run
  // sat on a 1 px boundary this harness's Chromium does not reach; this test keeps the flow covered.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic switch-back clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic switch-back Uvita clip", 1);
  const browser = await launchTestBrowser(t, { scrollbars: true });
  for (const locale of ["en", "es-CR"] as const) {
    const context = await browser.newContext({ viewport: PHONE, locale: "en-US" });
    if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await fakeGoogle(page);
    await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
    await page.goto(app, { waitUntil: "networkidle" });
    await settled(page);
    await page.locator(".landing-ask button").first().click();
    await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-map-view") === "area"
      && Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
    await settled(page);
    await mapFrame(page).evaluate((frame) => window.scrollBy({ top: frame.getBoundingClientRect().top - 186, behavior: "instant" }));
    const where = `${locale} 390px with a scrollbar`;
    // As a visitor (and the evidence run) does: a moment with each player, the beach section in view.
    const rest = async () => { await delay(1_200); await page.locator(".landing-beaches").scrollIntoViewIfNeeded(); await delay(300); };
    await rest();
    await page.locator("[data-nearby='dominical'] .landing-nearby-actions button").first().click();
    await miniIs(page, "Playa Dominical", dominical);
    await assertPlayerClear(page, "dominical", where);
    await rest();
    await pin(page, "uvita").click();
    await miniIs(page, "Playa Chamon", uvita);
    await assertPlayerClear(page, "uvita", where);
    await rest();
    await pin(page, "dominical").click();
    await miniIs(page, "Playa Dominical", dominical);
    await assertPlayerClear(page, "dominical", `${where}, back again`);
    await assertReachable(page, ["uvita"], `with Dominical open again, ${where}`);
    await context.close();
  }
});

test("map-world: a card's Play after a pan or a zoom-out reframes the beaches found; a pending scroll belongs to one player", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic reframe clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic reframe Uvita clip", 1);
  const browser = await launchTestBrowser(t);
  const open = async (viewport: { width: number; height: number }, phone: boolean) => {
    const context = await browser.newContext({ viewport, locale: "en-US", isMobile: phone, hasTouch: phone });
    // Each step of the page's own scroll (it scrolls frame by frame with window.scrollTo), so a scroll left
    // running after its player went away shows up.
    await context.addInitScript(() => {
      const record = window as unknown as { __ownScrolls: number[] };
      record.__ownScrolls = [];
      const scroll = window.scrollTo.bind(window);
      window.scrollTo = ((...args: Parameters<typeof window.scrollTo>) => { record.__ownScrolls.push(performance.now()); return scroll(...args); }) as typeof window.scrollTo;
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await fakeGoogle(page);
    const location = await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
    const clips = clipRequests(page);
    await page.goto(app, { waitUntil: "networkidle" });
    await settled(page);
    await question(page).getByRole("button", { name: "Allow location check" }).click();
    await nearView(page);
    return { context, page, clips, location };
  };
  // At the near view's zoom, not still on the world view the flight starts from.
  async function nearView(page: Page) {
    await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-map-view") === "area"
      && Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
    await settled(page);
  }
  const ownScrolls = (page: Page) => page.evaluate(() => (window as unknown as { __ownScrolls: number[] }).__ownScrolls.length);
  const play = (page: Page, id: string) => page.locator(`[data-nearby='${id}']`).getByRole("button", { name: "Play clip", exact: true }).click();

  for (const [viewport, phone] of [[DESKTOP, false], [PHONE, true]] as const) {
    const { context, page, clips, location } = await open(viewport, phone);
    const where = `${viewport.width}px`;
    const pan = async () => {
      await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
      await settled(page);
    };
    // A Play waiting for its pin is cancelled by "Show all beaches" before the map gets there: nothing plays
    // later, in the map or in the List view.
    await pan();
    await play(page, "dominical");
    await page.getByRole("button", { name: "Show all beaches", exact: true }).click();
    await delay(3_000);
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world", `Show all wins over a pending Play, ${where}`);
    assert.equal(await page.locator(".landing-map-frame").getAttribute("data-view"), "map", "no switch to the List view");
    assert.equal(await mini(page).count(), 0);
    assert.equal(await videos(page).count(), 0);
    assert.deepEqual(clips, [], "a cancelled Play loads no clip");
    await page.getByRole("button", { name: "Use my location", exact: true }).click();
    await nearView(page);
    // A new location check while a Play still waits for its pin (the reply held back) replaces that Play:
    // past the 2.5 s fallback the check is still running, nothing plays and no clip is requested.
    await pan();
    await play(page, "dominical");
    await location.mode("pending");
    await page.getByRole("button", { name: "Use my location", exact: true }).click();
    await delay(3_000);
    assert.match(await bar(page).textContent() ?? "", /Locating/, `the newer location check is still running, ${where}`);
    assert.equal(await page.locator(".landing-map-frame").getAttribute("data-view"), "map");
    assert.equal(await mini(page).count(), 0);
    assert.equal(await videos(page).count(), 0);
    assert.deepEqual(clips, [], "the replaced Play loads no clip");
    await location.mode("near");
    await location.finish();
    await delay(1_200);
    await nearView(page);
    assert.equal(await mini(page).count(), 0, "a location answer opens no player");
    assert.deepEqual(clips, [], "nor loads a clip");
    // Panned until Dominical's pin leaves the map: its card's Play brings the beaches found back and opens it there.
    await pan();
    assert.equal(await pin(page, "dominical").count(), 0, `Dominical panned off the map, ${where}`);
    assert.deepEqual(clips, [], "panning loads no clip");
    await play(page, "dominical");
    await miniIs(page, "Playa Dominical", dominical);
    await assertPlayerClear(page, "dominical", `after a pan, ${where}`);
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "area");
    assert.equal(await page.locator(".landing-map-frame").getAttribute("data-view"), "map", "still the Map view");
    await page.keyboard.press("Escape");
    await mini(page).waitFor({ state: "detached" });
    await settled(page);
    // Zoomed far out until both beaches share one marker: the same.
    const zoom = Number(await mapFrame(page).getAttribute("data-map-zoom"));
    await page.evaluate(() => (window as unknown as { __fakeMap: { setZoom(zoom: number): void } }).__fakeMap.setZoom(4));
    await settled(page);
    assert.equal(await pin(page, "dominical").count(), 0, `Dominical inside a marker after zooming out, ${where}`);
    await play(page, "uvita");
    await miniIs(page, "Playa Chamon", uvita);
    await assertPlayerClear(page, "uvita", `after a zoom-out, ${where}`);
    assert.ok(Number(await mapFrame(page).getAttribute("data-map-zoom")) >= zoom - 0.01, "back at the near view's zoom");
    await assertReachable(page, ["dominical"], `with Uvita open after a zoom-out, ${where}`);
    t.diagnostic(`reframe ${where}: Play after pan and after zoom-out opened the pin's player`);
    await context.close();
  }

  // 320 px: Play from a card below the map scrolls the map into view first. Switching beaches or closing while
  // that scroll is pending leaves nothing running, and only the current player is placed once it settles.
  {
    const { context, page } = await open({ width: 320, height: 640 }, true);
    await play(page, "dominical");
    await play(page, "uvita");
    await miniIs(page, "Playa Chamon", uvita);
    await assertPlayerClear(page, "uvita", "320px after a switch during the scroll");
    const scrolled = await ownScrolls(page);
    assert.ok(scrolled >= 1, "the map was scrolled into view for the player");
    await delay(1_500);
    assert.equal(await ownScrolls(page), scrolled, "no scroll left running after switching");
    assert.equal(await miniTitle(page).textContent(), "Playa Chamon");
    await page.keyboard.press("Escape");
    await mini(page).waitFor({ state: "detached" });
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await play(page, "dominical");
    await page.keyboard.press("Escape");
    const closedAt = await ownScrolls(page);
    const stoppedAt = await page.evaluate(() => scrollY);
    await delay(1_500);
    assert.equal(await ownScrolls(page), closedAt, "no scroll left running after closing during the scroll");
    assert.equal(await page.evaluate(() => scrollY), stoppedAt, "the page stays where closing left it");
    assert.equal(await mini(page).count(), 0, "a closed player stays closed");
    await context.close();
  }
});

test("map-world: right after a card's Play, a finger scroll and a tap reach Show all beaches and Use my location", { timeout: 480_000 }, async (t) => {
  // QA on 86dece8 (320 and 390 px, both languages, reduced motion): after an offscreen Dominical's Play, the tap
  // on "Show all beaches" closed the player as the finger lifted, the result bar came back from aside and moved
  // the button from under the click; a page scroll made after the player was shown had the page scroll the
  // map back into view by itself, under the tap meant for "Use my location". Here with trusted touch input
  // (a finger scroll that Chromium's own touch handling turns into a page scroll, then a touchscreen tap), at
  // once after the Play or the moment its player shows, with either motion preference: the tap
  // reaches its button and does its job, a Play still waiting is dropped at the first touch (no clip request
  // at all), and a player already shown (its clip requested before that touch) is closed by the tap, with the
  // result bar's buttons where the finger found them.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  await fixtures.publish("dominical", "Synthetic rapid touch clip", 2);
  await fixtures.publish("uvita", "Synthetic rapid touch Uvita clip", 1);
  const browser = await launchTestBrowser(t);
  const words = {
    en: { allow: "Allow location check", play: "Play clip", reset: "Show all beaches", locate: "Use my location", locating: "Locating…" },
    "es-CR": { allow: "Permitir la verificación de ubicación", play: "Reproducir video", reset: "Ver todas las playas", locate: "Usar mi ubicación", locating: "Buscando su ubicación…" },
  } as const;
  type TouchLog = { inputs: { type: string; t: number }[]; clicks: string[]; videos: number[] };
  for (const locale of ["en", "es-CR"] as const) {
    for (const [width, height] of [[320, 640], [390, 844]] as const) {
      for (const motion of ["reduce", "no-preference"] as const) {
        for (const [action, phase] of [["reset", "waiting"], ["locate", "waiting"], ["reset", "shown"], ["locate", "shown"]] as const) {
          const where = `${locale} ${width}px ${motion === "reduce" ? "reduced motion" : "default motion"} ${action} (Play ${phase})`;
          const context = await browser.newContext({ viewport: { width, height }, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: motion });
          await t.test(where, async () => {
            try {
              if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
              // What reached the page: each press, the button each click landed on, and when the page gave a video
              // its clip (the page's own clip request; the network request follows a moment later).
              await context.addInitScript(() => {
                const record: TouchLog = { inputs: [], clicks: [], videos: [] };
                const seen = new WeakSet<Element>();
                new MutationObserver(() => {
                  for (const video of document.querySelectorAll("video[src]")) if (!seen.has(video)) { seen.add(video); record.videos.push(performance.now()); }
                }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
                Object.assign(window, { __touch: record });
                for (const type of ["pointerdown", "pointercancel", "click"]) addEventListener(type, () => record.inputs.push({ type, t: performance.now() }), { capture: true, passive: true });
                addEventListener("click", (event) => {
                  const button = event.target instanceof Element ? event.target.closest("button") : null;
                  record.clicks.push(button?.textContent?.trim() || button?.getAttribute("aria-label") || "none");
                }, { capture: true, passive: true });
              });
              const page = await context.newPage();
              page.setDefaultTimeout(8_000);
              await fakeGoogle(page);
              const location = await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
              const clips = clipRequests(page);
              await page.goto(app, { waitUntil: "networkidle" });
              await settled(page);
              const said = words[locale];
              await page.locator(".landing-ask").getByRole("button", { name: said.allow }).tap();
              await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-map-view") === "area"
                && Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
              await settled(page);
              await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
              await settled(page);
              assert.equal(await pin(page, "dominical").count(), 0, `Dominical panned off the map, ${where}`);
              if (action === "locate") await location.mode("pending");
              const control = page.getByRole("button", { name: said[action], exact: true });
              const session = await context.newCDPSession(page);
              await page.locator("[data-nearby='dominical']").getByRole("button", { name: said.play, exact: true }).tap();
              // "shown": the finger comes back the moment Dominical's player is on screen.
              if (phase === "shown") await mini(page).waitFor({ state: "visible" });
              const played = await page.evaluate(() => performance.now());
              // At once: a finger scroll (from the page's left margin, held still before lifting, so no fling) until
              // the control is well inside the screen. Chromium's own touch handling scrolls the page.
              const swipe = async (from: number, by: number) => {
                await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 6, y: from }] });
                for (let i = 1; i <= 8; i++) {
                  await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 6, y: from - (by * i) / 8 }] });
                  await delay(16);
                }
                await delay(120);
                await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
              };
              for (let step = 0; step < 6; step++) {
                const edge = await control.evaluate((element) => { const box = element.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; });
                if (edge.top >= 16 && edge.bottom <= height - 16) break;
                const distance = (edge.top + edge.bottom) / 2 - height * 0.55;
                const span = Math.sign(distance) * Math.min(Math.abs(distance), height - 120);
                await swipe(span > 0 ? height - 40 : 40, span);
              }
              // ... and a tap on its centre, which is checked to be the control right before the finger comes down.
              const box = (await control.boundingBox())!;
              const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
              const under = await control.evaluate((element, { x, y }) => {
                const hit = document.elementFromPoint(x, y);
                return { ok: element.contains(hit), hit: `${hit?.tagName}.${hit?.className}`, y, scroll: scrollY, inner: innerHeight };
              }, centre);
              assert.ok(under.ok, `the control is under the finger, ${where}: ${JSON.stringify(under)}`);
              await page.touchscreen.tap(centre.x, centre.y);
              await delay(3_100);
              const record = await page.evaluate(() => (window as unknown as { __touch: TouchLog }).__touch);
              const touched = record.inputs.find((input) => input.type === "pointerdown" && input.t > played)?.t;
              assert.ok(touched !== undefined, `the finger reached the page after the Play, ${where}`);
              // When each clip request started, on the page's clock (the video's own request).
              const requested = await page.evaluate(() => performance.getEntriesByType("resource")
                .filter((entry) => new URL(entry.name).pathname.startsWith("/api/landing-clip/")).map((entry) => entry.startTime));
              const state = await page.evaluate(() => ({
                view: document.querySelector(".landing-map")?.getAttribute("data-map-view"),
                surface: document.querySelector(".landing-map-frame")?.getAttribute("data-view"),
                players: document.querySelectorAll("[data-mini-player], video").length,
              }));
              const detail = `${JSON.stringify({ ...state, clicks: record.clicks, clips: clips.length, requested, videos: record.videos, touched, played, inputs: record.inputs.slice(-8) })}`;
              assert.equal(record.clicks.at(-1), said[action], `the tap's click reached ${said[action]}, ${where}: ${detail}`);
              assert.equal(state.view, action === "reset" ? "world" : "area", `${action} did its job, ${where}: ${detail}`);
              assert.equal(state.surface, "map", `no switch to the List view, ${where}`);
              assert.equal(state.players, 0, `no player and no video, ${where}: ${detail}`);
              // A clip only for a Play already carried out before the first touch: its video got the clip earlier.
              assert.ok(record.videos.every((at) => at < touched), `no clip given to a video after the first touch, ${where}: ${detail}`);
              assert.ok(clips.length <= record.videos.length && requested.length === clips.length, `no clip request without such a video, ${where}: ${detail}`);
              // Default motion: the Play waits for the map's one-second flight, and the touch drops it first.
              if (phase === "waiting" && motion === "no-preference") assert.deepEqual(clips, [], `a Play still waiting requests no clip, ${where}`);
              if (phase === "shown") assert.equal(record.videos.length, 1, `the shown player had requested its clip, ${where}: ${detail}`);
              if (action === "locate") {
                assert.ok((await bar(page).textContent())?.endsWith(said.locating), `the new location check is running, ${where}`);
                await location.mode("near");
                await location.finish();
                await settled(page);
                await delay(400);
                assert.equal(await page.locator("[data-mini-player], video").count(), 0, `the location answer opens no player, ${where}`);
                assert.equal(clips.length, requested.length, `and requests no clip, ${where}`);
              }
              t.diagnostic(`rapid touch ${where}: tap reached ${said[action]}; ${record.videos.length ? `Play carried out ${Math.round(touched - record.videos[0])} ms before the first touch, then stopped` : "the waiting Play was dropped, no clip requested"}`);
            } finally {
              await context.close();
            }
          });
        }
      }
    }
  }
  // A finger on the map while it flies back for a waiting Play: the flight stops where it is (the visitor's own
  // pan wins), and the Play is dropped: no clip, no List view after the fallback time.
  {
    const context = await browser.newContext({ viewport: PHONE, locale: "en-US", isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await fakeGoogle(page);
      await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
      const clips = clipRequests(page);
      await page.goto(app, { waitUntil: "networkidle" });
      await settled(page);
      await page.locator(".landing-ask").getByRole("button", { name: "Allow location check" }).tap();
      await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
      await settled(page);
      await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
      await settled(page);
      await page.locator("[data-nearby='dominical']").getByRole("button", { name: "Play clip", exact: true }).tap();
      const frame = (await mapFrame(page).boundingBox())!;
      await mapFrame(page).evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
      assert.equal(await mapFrame(page).getAttribute("data-moving"), "true", "the map is flying back for the Play");
      const box = (await mapFrame(page).boundingBox())!;
      const session = await context.newCDPSession(page);
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      const camera = await page.evaluate(() => JSON.stringify((window as unknown as { __maps: { cameras: unknown[] } }).__maps.cameras.at(-1)));
      await delay(300);
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      assert.equal(await mapFrame(page).getAttribute("data-moving"), null, "the flight stopped at the touch");
      assert.equal(await page.evaluate(() => JSON.stringify((window as unknown as { __maps: { cameras: unknown[] } }).__maps.cameras.at(-1))), camera, "no later flight frame moved the map");
      await delay(3_000);
      assert.equal(await page.locator(".landing-map-frame").getAttribute("data-view"), "map", "no List view after the fallback time");
      assert.equal(await page.locator("[data-mini-player], video").count(), 0);
      assert.deepEqual(clips, [], "the dropped Play requested no clip");
      t.diagnostic(`rapid touch 390px default motion: a finger on the flying map (${Math.round(frame.width)} px) stopped the flight and dropped the Play`);
    } finally {
      await context.close();
    }
  }
});

// HERO-29 (hosted CI #99, replayed 3/3 on main): a card's Play waiting for its pin calls up the player the moment
// the pin is back, but React renders that choice in a later task. A first touch that lands in between used to clear
// the "not shown yet" mark while the queued choice survived, so the player still opened and its video asked for the
// clip 9–16 ms after the touch. Here the renderer's next scheduler task after the returning pin is held, while no
// video has a source, and released by the first trusted touch, so the touch always lands in that gap (no timing
// luck, no sleep). Then a finger scroll and a tap on "Use my location": no source and no clip request after the
// touch, the tap does its job, Map stays selected and no player opens. With the player already loaded before the
// touch, the tap closes it without reopening and only its own earlier request exists. Both languages and motions.
// The same gap on the late fallback (review of f3a07a8): with the map not drawing (slow Maps), the pin never comes
// back and the 2.5 s timer queues the List and its player instead. A touch before that renders used to let both go
// on (the view switched to List and the clip was requested ~10 ms after the touch); now it cancels them, the guest
// stays on Map and never sees List, and the location tap then completes normally.
test("HERO-29: a touch right after a waiting Play's pin returns cancels the queued player before it requests a clip", { timeout: 300_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  await fixtures.publish("dominical", "Synthetic queued Play clip", 2);
  await fixtures.publish("uvita", "Synthetic queued Play Uvita clip", 1);
  const browser = await launchTestBrowser(t);
  const words = {
    en: { allow: "Allow location check", play: "Play clip", locate: "Use my location", locating: "Locating…" },
    "es-CR": { allow: "Permitir la verificación de ubicación", play: "Reproducir video", locate: "Usar mi ubicación", locating: "Buscando su ubicación…" },
  } as const;
  type Log = { downs: { t: number; src: boolean; view: string | null }[]; clicks: string[]; videos: number[]; marks: { name: string; t: number }[]; lists: number[] };
  const width = 320, height = 640;
  for (const phase of ["queued", "fallback", "loaded"] as const) for (const locale of ["en", "es-CR"] as const) for (const motion of ["reduce", "no-preference"] as const) {
    const where = `${phase} player, ${locale}, ${motion === "reduce" ? "reduced" : "default"} motion, ${width}px`;
    await t.test(where, async () => {
      const context = await browser.newContext({ viewport: { width, height }, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: motion });
      try {
        if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
        await context.addInitScript((hold: "queued" | "fallback" | "loaded") => {
          const log: Log = { downs: [], clicks: [], videos: [], marks: [], lists: [] };
          Object.assign(window, { __hero29: log });
          const mark = (name: string) => log.marks.push({ name, t: performance.now() });
          let armed = false, back = false, held = false;
          let pulled: (() => void) | undefined;
          const release = () => { const post = pulled; pulled = undefined; if (post) { mark("release"); post(); } };
          // Recorded first, before the held render is let go (that listener comes after this one).
          addEventListener("pointerdown", (event) => {
            // Only touches after the Play's own click (its press came before it).
            if (event.isTrusted && armed) log.downs.push({ t: performance.now(), src: Boolean(document.querySelector("video[src]")),
              view: document.querySelector(".landing-map-frame")?.getAttribute("data-view") ?? null });
          }, { capture: true, passive: true });
          if (hold === "fallback") {
            // The late fallback: the pin cannot come back (the map does not draw), so the page's own 2.5 s timer
            // switches to List and calls up the player there; React renders that in its next task, held below.
            const timeout = window.setTimeout.bind(window);
            window.setTimeout = ((callback: TimerHandler, ms?: number, ...args: unknown[]) => {
              if (!armed || back || ms !== 2500 || typeof callback !== "function") return timeout(callback, ms, ...args);
              return timeout(() => { back = true; mark("fallback"); (callback as (...a: unknown[]) => void)(...args); }, ms);
            }) as typeof window.setTimeout;
          }
          if (hold === "queued") {
            // The returning pin: the page looks it up after each render while the Play waits, and calls up the
            // player once it is there and the map is still. That render runs past one scheduler slice here, so
            // React renders the new choice in its next task, the one held below.
            const lookup = Element.prototype.querySelector;
            Element.prototype.querySelector = function (this: Element, selector: string) {
              const found = lookup.call(this, selector);
              if (armed && !back && found && selector === 'button.landing-map-pin[data-beach="dominical"]'
                && !document.querySelector(".landing-map")?.hasAttribute("data-moving")) {
                back = true;
                mark("pin-back");
                const until = performance.now() + 12;
                while (performance.now() < until) { /* one long task */ }
              }
              return found;
            };
          }
          if (hold !== "loaded") {
            const Native = window.MessageChannel;
            window.MessageChannel = class extends Native {
              constructor() {
                super();
                const post = this.port2.postMessage.bind(this.port2);
                this.port2.postMessage = (data: unknown, ...rest: unknown[]) => {
                  const send = () => Reflect.apply(post, null, [data, ...rest]);
                  if (data === null && back && !held && !document.querySelector("video[src]")) {
                    held = true;
                    pulled = send;
                    mark("hold");
                  } else send();
                };
              }
            };
            addEventListener("pointerdown", (event) => { if (event.isTrusted && pulled) queueMicrotask(release); }, { capture: true });
          }
          addEventListener("click", (event) => {
            const button = event.target instanceof Element ? event.target.closest("button") : null;
            if (event.isTrusted && button?.closest("[data-nearby='dominical']")) armed = true;
            log.clicks.push(button?.textContent?.trim() || button?.getAttribute("aria-label") || "none");
          }, { capture: true, passive: true });
          const seen = new WeakSet<Element>();
          let listed = false;
          new MutationObserver(() => {
            for (const video of document.querySelectorAll("video[src]")) if (!seen.has(video)) { seen.add(video); log.videos.push(performance.now()); }
            // Every time the List is put on screen after the Play.
            const list = armed && document.querySelector(".landing-map-frame")?.getAttribute("data-view") === "list";
            if (list && !listed) log.lists.push(performance.now());
            listed = list;
          }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src", "data-view"] });
        }, phase);
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        await fakeGoogle(page);
        const location = await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
        const clips = clipRequests(page);
        const read = () => page.evaluate(() => (window as unknown as { __hero29: Log }).__hero29);
        await page.goto(app, { waitUntil: "networkidle" });
        await settled(page);
        const said = words[locale];
        await page.locator(".landing-ask").getByRole("button", { name: said.allow }).tap();
        await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-map-view") === "area"
          && Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
        await settled(page);
        await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
        await settled(page);
        assert.equal(await pin(page, "dominical").count(), 0, `Dominical panned off the map, ${where}`);
        await location.mode("pending");
        // Slow Maps: nothing draws, so the pin cannot come back before the fallback.
        if (phase === "fallback") await page.evaluate(() => { (window as unknown as { __mapsNoDraw: boolean }).__mapsNoDraw = true; });
        const played = await page.evaluate(() => performance.now());
        await page.locator("[data-nearby='dominical']").getByRole("button", { name: said.play, exact: true }).tap();
        if (phase !== "loaded") {
          // The pin is back (or the fallback is due), the player is called up, and its render waits for the first touch.
          await page.waitForFunction(() => (window as unknown as { __hero29: Log }).__hero29.marks.some((m) => m.name === "hold"), undefined, { timeout: 5_000 });
        } else {
          await mini(page).waitFor({ state: "visible" });
          await page.locator("video[src]").waitFor({ state: "attached" });
        }
        // A finger scroll from the page's left margin (held before lifting, so no fling) until the control is
        // well inside the screen, then a tap on its centre, checked to be the control first.
        const control = page.getByRole("button", { name: said.locate, exact: true });
        const session = await context.newCDPSession(page);
        const swipe = async (from: number, by: number) => {
          await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 6, y: from }] });
          for (let i = 1; i <= 8; i++) {
            await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 6, y: from - (by * i) / 8 }] });
            await delay(16);
          }
          await delay(120);
          await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        };
        let swiped = false;
        for (let step = 0; step < 6; step++) {
          const edge = await control.evaluate((element) => { const box = element.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; });
          if (swiped && edge.top >= 16 && edge.bottom <= height - 16) break;
          const distance = (edge.top + edge.bottom) / 2 - height * 0.55;
          // The first touch is always a scroll, even when the control is already in view.
          const span = Math.abs(distance) < 24 ? 24 : Math.sign(distance) * Math.min(Math.abs(distance), height - 120);
          await swipe(span > 0 ? height - 40 : 40, span);
          swiped = true;
        }
        const box = (await control.boundingBox())!;
        const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        assert.ok(await control.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), centre), `the control is under the finger, ${where}`);
        await page.touchscreen.tap(centre.x, centre.y);
        await page.waitForFunction((text) => document.querySelector(".landing-bar [role=status]")?.textContent?.endsWith(text) ?? false, said.locating).catch(() => {});
        assert.ok((await bar(page).textContent())?.endsWith(said.locating), `a new location check is running, ${where}`);
        await location.mode("near");
        await location.finish();
        if (phase === "fallback") {
          await page.evaluate(() => {
            const data = window as unknown as { __mapsNoDraw: boolean; __fakeMap: { redraw(): void } };
            data.__mapsNoDraw = false;
            data.__fakeMap.redraw();
          });
        }
        await settled(page);
        const log = await read();
        const touched = log.downs[0]?.t;
        const requested = await page.evaluate(() => performance.getEntriesByType("resource")
          .filter((entry) => new URL(entry.name).pathname.startsWith("/api/landing-clip/")).map((entry) => entry.startTime));
        const state = await page.evaluate(() => ({
          view: document.querySelector(".landing-map")?.getAttribute("data-map-view"),
          surface: document.querySelector(".landing-map-frame")?.getAttribute("data-view"),
          players: document.querySelectorAll("[data-mini-player], video").length,
        }));
        const detail = JSON.stringify({ ...state, clicks: log.clicks.slice(-3), clips: clips.length, requested, videos: log.videos, lists: log.lists, touched, played, marks: log.marks, downs: log.downs.slice(0, 2) });
        t.diagnostic(`${where}: ${detail}`);
        assert.ok(touched !== undefined && touched > played, `the finger reached the page after the Play, ${where}`);
        assert.equal(log.clicks.at(-1), said.locate, `the tap's click reached ${said.locate}, ${where}: ${detail}`);
        assert.equal(state.view, "area", `the location check ended on the beaches found, ${where}: ${detail}`);
        assert.equal(state.surface, "map", `Map stays selected, ${where}: ${detail}`);
        assert.equal(state.players, 0, `no player and no video, ${where}: ${detail}`);
        assert.ok(log.videos.every((at) => at < touched!), `no clip given to a video after the first touch, ${where}: ${detail}`);
        assert.ok(requested.every((at) => at < touched!) && requested.length === clips.length, `no clip request after the first touch, ${where}: ${detail}`);
        assert.equal(log.downs[0].view, "map", `Map was on screen at the first touch, ${where}: ${detail}`);
        assert.deepEqual(log.lists, [], `the List never came on screen after the Play, ${where}: ${detail}`);
        if (phase !== "loaded") {
          assert.equal(log.downs[0].src, false, `no video source at the first touch, ${where}: ${detail}`);
          assert.ok(log.marks.some((m) => m.name === "release" && m.t >= touched!), `the held render ran only after the touch, ${where}: ${detail}`);
          assert.deepEqual([log.videos.length, clips.length], [0, 0], `the queued player requested no clip, ${where}: ${detail}`);
        } else {
          assert.equal(log.downs[0].src, true, `the player had its source before the touch, ${where}: ${detail}`);
          assert.ok(log.videos.length === 1 && clips.length <= 1, `only the loaded player's own request, ${where}: ${detail}`);
        }
      } finally {
        await context.close();
      }
    });
  }
});

test("map-world: Show all beaches and dismiss keep their hit areas while a player opens and closes", { timeout: 300_000 }, async (t) => {
  // Review of f8c6f69: at 390 px with reduced motion the result bar stepped aside about 34 ms after a card's Play
  // and moved "Show all beaches" up 64 px; the opening player then covered its old centre. A finger aimed at
  // the button before the change landed on the player. Here the buttons' boxes are recorded every frame from
  // before the Play until after the player closes, and a trusted touch aimed at the position measured before
  // the Play comes down across the transition (at once, one frame later, two frames later) or once the
  // player shows (dismiss): each one reaches its button.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  await fixtures.publish("dominical", "Synthetic stable bar clip", 2);
  await fixtures.publish("uvita", "Synthetic stable bar Uvita clip", 1);
  const browser = await launchTestBrowser(t);
  const words = {
    en: { allow: "Allow location check", play: "Play clip" },
    "es-CR": { allow: "Permitir la verificación de ubicación", play: "Reproducir video" },
  } as const;
  type Frames = { boxes: string[]; videos: number[]; downs: { t: number; on: string }[]; clicks: string[] };
  for (const locale of ["en", "es-CR"] as const) {
    for (const [width, height] of [[320, 640], [390, 844]] as const) {
      for (const motion of ["reduce", "no-preference"] as const) {
        for (const aim of [0, 16, 34, "dismiss"] as const) {
          const where = `${locale} ${width}px ${motion === "reduce" ? "reduced motion" : "default motion"} ${aim === "dismiss" ? "dismiss once the player shows" : `Show all +${aim} ms`}`;
          await t.test(where, async () => {
            const context = await browser.newContext({ viewport: { width, height }, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: motion });
            try {
              if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
              await context.addInitScript(() => {
                const record: Frames = { boxes: [], videos: [], downs: [], clicks: [] };
                Object.assign(window, { __bar: record });
                // Each distinct layout of the bar's two buttons on screen (where a finger finds them), frame by frame.
                const frame = () => {
                  const box = [...document.querySelectorAll(".landing-bar button")].map((button) => {
                    const rect = button.getBoundingClientRect();
                    return `${button.className.includes("show-all") ? "all" : "x"}:${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)}x${Math.round(rect.height)}`;
                  }).join(" ");
                  if (box && record.boxes.at(-1) !== box) record.boxes.push(box);
                  requestAnimationFrame(frame);
                };
                requestAnimationFrame(frame);
                const seen = new WeakSet<Element>();
                new MutationObserver(() => {
                  for (const video of document.querySelectorAll("video[src]")) if (!seen.has(video)) { seen.add(video); record.videos.push(performance.now()); }
                }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
                const name = (event: Event) => {
                  const button = event.target instanceof Element ? event.target.closest("button") : null;
                  return button?.className.includes("show-all") ? "all" : button?.className.includes("bar-dismiss") ? "x" : button ? button.className : "none";
                };
                addEventListener("pointerdown", (event) => record.downs.push({ t: performance.now(), on: name(event) }), { capture: true, passive: true });
                addEventListener("click", (event) => record.clicks.push(name(event)), { capture: true, passive: true });
              });
              const page = await context.newPage();
              page.setDefaultTimeout(8_000);
              await fakeGoogle(page);
              await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
              await page.goto(app, { waitUntil: "networkidle" });
              await settled(page);
              const said = words[locale];
              await page.locator(".landing-ask").getByRole("button", { name: said.allow }).tap();
              await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
              await settled(page);
              await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
              await settled(page);
              // The bar and the card's Play both on screen, as a visitor would have them.
              await page.evaluate(() => {
                const reset = document.querySelector(".landing-show-all")!.getBoundingClientRect();
                const play = document.querySelector("[data-nearby='dominical'] button")!.getBoundingClientRect();
                window.scrollBy({ top: (reset.top + reset.bottom + play.top + play.bottom) / 4 - innerHeight / 2, behavior: "instant" });
              });
              await settled(page);
              const target = page.locator(aim === "dismiss" ? ".landing-bar .landing-bar-dismiss" : ".landing-bar .landing-show-all");
              const box = (await target.boundingBox())!;
              const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
              assert.ok(await target.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), centre), `the button is on screen before the Play, ${where}`);
              const before = await page.evaluate(() => (window as unknown as { __bar: Frames }).__bar.boxes.at(-1));
              const session = await context.newCDPSession(page);
              await page.locator("[data-nearby='dominical']").getByRole("button", { name: said.play, exact: true }).tap();
              if (aim === "dismiss") await mini(page).waitFor({ state: "visible" });
              else if (aim) await delay(aim);
              await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [centre] });
              await delay(40);
              await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
              await delay(motion === "reduce" ? 600 : 1_500);
              const record = await page.evaluate(() => (window as unknown as { __bar: Frames }).__bar);
              const down = record.downs.at(-1)!;
              const state = await page.evaluate(() => ({
                view: document.querySelector(".landing-map")?.getAttribute("data-map-view"),
                players: document.querySelectorAll("[data-mini-player], video").length,
                bar: document.querySelector(".landing-bar [role=status]")?.textContent ?? "",
              }));
              const detail = JSON.stringify({ ...state, before, boxes: record.boxes.slice(-6), downs: record.downs.slice(-2), clicks: record.clicks.slice(-2), videos: record.videos });
              // From before the Play until the tap removed the bar, its buttons never moved.
              const moved = record.boxes.slice(record.boxes.lastIndexOf(before!)).filter((boxes) => boxes !== before);
              assert.deepEqual(moved, [], `the bar's buttons kept their boxes, ${where}: ${detail}`);
              assert.equal(down.on, aim === "dismiss" ? "x" : "all", `the finger came down on the button, ${where}: ${detail}`);
              assert.equal(record.clicks.at(-1), aim === "dismiss" ? "x" : "all", `the click reached it, ${where}: ${detail}`);
              assert.equal(state.view, "world", `the map went back to the world, ${where}: ${detail}`);
              assert.equal(state.players, 0, `no player left, ${where}: ${detail}`);
              assert.equal(state.bar, "", `the location result is closed, ${where}`);
              assert.ok(record.videos.every((at) => at < down.t), `no clip given to a video after the touch, ${where}: ${detail}`);
              if (aim === "dismiss") assert.equal(record.videos.length, 1, `the shown player had its clip, ${where}`);
              t.diagnostic(`stable bar ${where}: ${aim === "dismiss" ? "dismiss" : "Show all"} reached at the position measured before the Play; ${record.videos.length ? "a clip already requested before the touch" : "no clip requested"}`);
            } finally {
              await context.close();
            }
          });
        }
      }
    }
  }
  // The same boxes with the player opened and closed again (outside tap), at 390 px in either language.
  for (const locale of ["en", "es-CR"] as const) {
    const context = await browser.newContext({ viewport: PHONE, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    try {
      if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await fakeGoogle(page);
      await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
      await page.goto(app, { waitUntil: "networkidle" });
      await settled(page);
      await page.locator(".landing-ask .landing-ask-allow").tap();
      await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
      await settled(page);
      const boxes = () => page.locator(".landing-bar button").evaluateAll((buttons) => buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        return [Math.round(rect.left), Math.round(rect.top + scrollY), Math.round(rect.width), Math.round(rect.height)].join(",");
      }).join(" "));
      const closed = await boxes();
      await page.locator("[data-nearby='dominical'] button").first().tap();
      await mini(page).waitFor({ state: "visible" });
      assert.equal(await page.locator(".landing-bar[data-aside]").count(), 1, `the bar stepped aside for the player, ${locale}`);
      assert.equal(await boxes(), closed, `opening the player moved no bar button, ${locale}`);
      const frame = (await mapFrame(page).boundingBox())!;
      await page.touchscreen.tap(frame.x + frame.width - 20, frame.y + frame.height - 70);
      await mini(page).waitFor({ state: "detached" });
      assert.equal(await page.locator(".landing-bar[data-aside]").count(), 0, `the bar is back, ${locale}`);
      assert.equal(await boxes(), closed, `closing the player moved no bar button, ${locale}`);
      t.diagnostic(`stable bar 390px ${locale}: open and close kept both buttons' boxes (${closed})`);
    } finally {
      await context.close();
    }
  }
});

test("map-world: a press stops the page's own smooth scroll where it is; the visitor's scroll goes on", { timeout: 90_000 }, async (t) => {
  // Review of f8c6f69: a press during the smooth scroll that brings the map into view for a player dropped the
  // player but the browser went on scrolling 385 px under the held button. A held press, no drag, no wheel.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  await fixtures.publish("dominical", "Synthetic smooth scroll clip", 2);
  const browser = await launchTestBrowser(t);
  for (const viewport of [PHONE, { width: 320, height: 640 }]) {
    const where = `${viewport.width}px`;
    const context = await browser.newContext({ viewport, locale: "en-US", reducedMotion: "no-preference" });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await fakeGoogle(page);
      await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
      const clips = clipRequests(page);
      await page.goto(app, { waitUntil: "networkidle" });
      await settled(page);
      await question(page).getByRole("button", { name: "Allow location check" }).click();
      await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
      await settled(page);
      // Only the bottom of the map in view, Dominical's pin on the map but above the screen.
      const play = page.locator("[data-nearby='dominical']").getByRole("button", { name: "Play clip", exact: true });
      await mapFrame(page).evaluate((frame) => window.scrollBy({ top: frame.getBoundingClientRect().bottom - 110, behavior: "instant" }));
      await play.scrollIntoViewIfNeeded();
      await settled(page);
      assert.ok(await pin(page, "dominical").count(), `Dominical's pin is on the map, ${where}`);
      const start = await page.evaluate(() => scrollY);
      await play.click();
      // The page's smooth scroll has started; a press then comes down on the page's margin and stays down.
      await page.waitForFunction((from) => Math.abs(scrollY - from) > 30, start, { polling: "raf" });
      await page.mouse.move(3, viewport.height / 2);
      await page.evaluate(() => {
        const record = window as unknown as { __pressedAt: number[] };
        record.__pressedAt = [];
        addEventListener("pointerdown", () => record.__pressedAt.push(scrollY), { capture: true, once: true });
      });
      await page.mouse.down();
      await delay(800);
      const held = await page.evaluate(() => ({ at: (window as unknown as { __pressedAt: number[] }).__pressedAt[0], now: scrollY }));
      await page.mouse.up();
      assert.ok(held.at !== undefined, `the press reached the page, ${where}`);
      assert.ok(Math.abs(held.now - held.at) <= 1, `the page stopped at the press: ${JSON.stringify({ start, ...held })}, ${where}`);
      assert.equal(await mini(page).count(), 0, `the player waiting for that scroll was dropped, ${where}`);
      assert.deepEqual(clips, [], `and requested no clip, ${where}`);
      await delay(400);
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - held.at) <= 1, `nothing scrolls the page later, ${where}`);
      // The visitor's own scroll still works.
      await page.mouse.move(viewport.width / 2, viewport.height - 40);
      await page.mouse.wheel(0, -200);
      await page.waitForFunction((from) => Math.abs(scrollY - from) > 50, held.at);
      t.diagnostic(`smooth scroll ${where}: started ${Math.round(Math.abs(held.at - start))} px into it, the held press stopped it; a wheel then scrolled`);
    } finally {
      await context.close();
    }
  }
});

test("map-world: keyboard navigation during the page's own scroll for a Play wins; Play alone still opens", { timeout: 180_000 }, async (t) => {
  // Review of c864642: at 320 × 640, default motion, Enter on a card's Play with only the map's bottom in view
  // started the page's reveal scroll; Tab reached the map credit link at y 550 and the scroll carried it to
  // y 813, below the screen; End during that scroll was overridden too, and the player then took focus.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic keyboard reveal clip", 2);
  const browser = await launchTestBrowser(t);
  const allow = { en: "Allow location check", "es-CR": "Permitir la verificación de ubicación" } as const;
  const playName = { en: "Play clip", "es-CR": "Reproducir video" } as const;
  const viewport = { width: 320, height: 640 };
  const keys = { "Tab ×4": ["Tab", "Tab", "Tab", "Tab"], "Shift+Tab ×2": ["Shift+Tab", "Shift+Tab"], End: ["End"] } as const;
  for (const locale of ["en", "es-CR"] as const) {
    for (const scenario of ["Play alone", "Tab ×4", "Shift+Tab ×2", "End", "End during the camera flight"] as const) {
      const where = `${locale} 320px ${scenario}`;
      const context = await browser.newContext({ viewport, locale: "en-US", reducedMotion: "no-preference" });
      try {
        if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        await fakeGoogle(page);
        await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
        const clips = clipRequests(page);
        await page.goto(app, { waitUntil: "networkidle" });
        await settled(page);
        await page.getByRole("button", { name: allow[locale], exact: true }).click();
        await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
        await settled(page);
        const flight = scenario === "End during the camera flight";
        if (flight) {
          await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
          await settled(page);
        }
        // Only the bottom of the map in view; the card's Play on screen and focused, as Tab would leave it.
        const play = page.locator("[data-nearby='dominical']").getByRole("button", { name: playName[locale], exact: true });
        await mapFrame(page).evaluate((frame) => window.scrollBy({ top: frame.getBoundingClientRect().bottom - 110, behavior: "instant" }));
        await play.scrollIntoViewIfNeeded();
        await settled(page);
        await play.focus();
        if (!flight) assert.ok(await pin(page, "dominical").count(), `Dominical's pin is on the map, ${where}`);
        await page.evaluate(() => {
          const record = window as unknown as { __keyAt: number[] };
          record.__keyAt = [];
          addEventListener("keydown", (event) => { if (event.key !== "Enter" && event.key !== "Shift") record.__keyAt.push(scrollY); }, { capture: true });
        });
        const start = await page.evaluate(() => scrollY);
        await page.keyboard.press("Enter");
        if (scenario === "Play alone") {
          // Uninterrupted: the map comes into view, the player opens there and takes focus.
          await miniIs(page, "Playa Dominical", dominical);
          await page.waitForFunction(() => document.activeElement?.id === "landing-mini-title");
          const frame = await mapFrame(page).evaluate((element) => { const box = element.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; });
          assert.ok(frame.top >= -1 && frame.top < viewport.height, `the map came into view, ${where}: ${JSON.stringify(frame)}`);
          t.diagnostic(`keyboard reveal ${where}: the page scrolled ${Math.round(Math.abs((await page.evaluate(() => scrollY)) - start))} px, the player opened with focus on its heading`);
          continue;
        }
        if (flight) {
          // The camera is still flying to the pin: the page has not moved yet.
          assert.equal(await page.locator(".landing-map").getAttribute("data-moving"), "true", `the camera is in flight, ${where}`);
        } else {
          // The page's own scroll has really started.
          await page.waitForFunction((from) => Math.abs(scrollY - from) > 30, start, { polling: "raf" });
        }
        const pressed = flight ? ["End"] : [...keys[scenario as keyof typeof keys]];
        for (const key of pressed) await page.keyboard.press(key);
        const bottom = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
        if (pressed[0] === "End") {
          // The native End scroll goes all the way, and stays there.
          await page.waitForFunction((end) => scrollY >= end - 1, bottom, { timeout: 4_000 }).catch(() => undefined);
          const at = await page.evaluate(() => scrollY);
          assert.ok(at >= bottom - 1, `End reached the end of the page, ${where}: ${JSON.stringify({ start, at, bottom })}`);
          if (flight) await page.waitForFunction(() => !document.querySelector(".landing-map")?.hasAttribute("data-moving"));
          await delay(700);
          assert.ok(await page.evaluate((end) => scrollY >= end - 1, bottom), `nothing scrolled the page back, ${where}`);
        } else {
          await delay(700);
          const focus = await page.evaluate(() => {
            const element = document.activeElement as HTMLElement | null;
            const box = element?.getBoundingClientRect();
            return { what: element?.outerHTML.slice(0, 60), top: box?.top ?? -1, bottom: box?.bottom ?? -1, y: scrollY };
          });
          assert.ok(focus.top >= -1 && focus.bottom <= viewport.height + 1, `the element ${pressed.length} keys reached is on screen, ${where}: ${JSON.stringify(focus)}`);
          await delay(500);
          const later = await page.evaluate(() => ({ what: document.activeElement?.outerHTML.slice(0, 60), y: scrollY }));
          assert.deepEqual(later, { what: focus.what, y: focus.y }, `focus and page stayed there, ${where}`);
        }
        const keyAt = await page.evaluate(() => (window as unknown as { __keyAt: number[] }).__keyAt[0]);
        assert.notEqual(await page.evaluate(() => document.activeElement?.id), "landing-mini-title", `the player took no focus, ${where}`);
        const shown = await page.evaluate(() => ({ focus: document.activeElement?.outerHTML.slice(0, 90), player: document.querySelector("#landing-mini")?.getAttribute("data-mini-player") ?? null,
          visible: Boolean(document.querySelector<HTMLElement>("#landing-mini")?.checkVisibility()),
          onPin: document.activeElement?.closest(".landing-map-pin")?.getAttribute("data-beach") ?? null }));
        if (shown.onPin) {
          // Shift+Tab came to rest on a pin: its own focus preview is the ordinary result, not the Play's player.
          assert.ok(!shown.visible || shown.player === shown.onPin, `only the focused pin's own preview, ${where}: ${JSON.stringify(shown)}`);
        } else {
          assert.equal(shown.visible, false, `no player came over the visitor's place, ${where}: ${JSON.stringify(shown)}`);
          assert.deepEqual(clips, [], `and no clip was requested, ${where}`);
        }
        t.diagnostic(`keyboard reveal ${where}: ${flight ? "during the flight" : `${Math.round(Math.abs(keyAt - start))} px into the page's scroll`}, ${pressed.join(" ")} won; ${shown.onPin ? `focus rests on the ${shown.onPin} pin (its own preview ${shown.visible ? "shown" : "not shown"})` : "no player, no clip"}`);
      } finally {
        await context.close();
      }
    }
  }
});

test("map-world: a Play waiting past the List fallback gives way to keyboard navigation; alone it still falls back", { timeout: 150_000 }, async (t) => {
  // Review of 1a68200: Dominical panned away, Enter on its card's Play, the map's next drawing held back past
  // the 2.5 s fallback, End during the flight: the page reached its end, then the fallback still switched to
  // the List, requested a clip and focused its video 638 px above the screen.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  await fixtures.publish("dominical", "Synthetic delayed projection clip", 2);
  const browser = await launchTestBrowser(t);
  const allow = { en: "Allow location check", "es-CR": "Permitir la verificación de ubicación" } as const;
  const playName = { en: "Play clip", "es-CR": "Reproducir video" } as const;
  const viewport = { width: 320, height: 640 };
  const view = (page: Page) => page.locator(".landing-map-frame").getAttribute("data-view");
  const focused = (page: Page) => page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const box = element?.getBoundingClientRect();
    return { what: element?.outerHTML.slice(0, 70), tag: element?.tagName, top: Math.round(box?.top ?? 0), bottom: Math.round(box?.bottom ?? 0) };
  });
  for (const locale of ["en", "es-CR"] as const) {
    for (const scenario of ["End", "Tab", "no key"] as const) {
      const where = `${locale} 320px ${scenario}`;
      const context = await browser.newContext({ viewport, locale: "en-US", reducedMotion: "no-preference" });
      try {
        if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        await fakeGoogle(page);
        await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
        const clips = clipRequests(page);
        await page.goto(app, { waitUntil: "networkidle" });
        await settled(page);
        await page.getByRole("button", { name: allow[locale], exact: true }).click();
        await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
        await settled(page);
        await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
        await settled(page);
        const play = page.locator("[data-nearby='dominical']").getByRole("button", { name: playName[locale], exact: true });
        await mapFrame(page).evaluate((frame) => window.scrollBy({ top: frame.getBoundingClientRect().bottom - 110, behavior: "instant" }));
        await play.scrollIntoViewIfNeeded();
        await settled(page);
        await play.focus();
        // The map's next drawings are held back, as a slow device or network might, past the fallback time.
        await page.evaluate(() => { (window as unknown as { __mapsNoDraw: boolean }).__mapsNoDraw = true; });
        await page.keyboard.press("Enter");
        assert.equal(await page.locator(".landing-map").getAttribute("data-moving"), "true", `the camera is in flight, ${where}`);
        if (scenario === "no key") {
          // Uninterrupted: after 2.5 s the List view plays it, with focus in its player.
          await page.waitForFunction(() => document.querySelector(".landing-map-frame")?.getAttribute("data-view") === "list", undefined, { timeout: 5_000 });
          await page.waitForFunction(() => document.activeElement?.tagName === "VIDEO");
          assert.ok(clips.length >= 1, `the List's player requested its clip, ${where}`);
          t.diagnostic(`delayed projection ${where}: the fallback opened the List with focus in its player`);
          continue;
        }
        await page.keyboard.press(scenario);
        const bottom = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
        const after = await focused(page);
        // The same element keeps focus; after Tab it also keeps its place on screen (End's own scroll moves it).
        const kept = async () => { const now = await focused(page); return scenario === "End" ? { ...now, top: 0, bottom: 0 } : now; };
        const expected = scenario === "End" ? { ...after, top: 0, bottom: 0 } : after;
        await delay(3_000);
        assert.equal(await view(page), "map", `no List view after the fallback time, ${where}`);
        assert.deepEqual(await kept(), expected, `focus stayed where the visitor took it, ${where}`);
        if (scenario === "Tab") assert.ok(after.top >= 0 && after.bottom <= viewport.height, `the control Tab reached is on screen, ${where}: ${JSON.stringify(after)}`);
        else assert.ok(await page.evaluate((end) => scrollY >= end - 1, bottom), `End reached the end of the page and stayed, ${where}`);
        assert.deepEqual(clips, [], `no clip requested, ${where}`);
        // The map draws again and the camera arrives: still nothing comes back for the Play.
        await page.evaluate(() => {
          (window as unknown as { __mapsNoDraw: boolean }).__mapsNoDraw = false;
          (window as unknown as { __fakeMap: { redraw(): void } }).__fakeMap.redraw();
        });
        await page.waitForFunction(() => !document.querySelector(".landing-map")?.hasAttribute("data-moving"));
        await delay(700);
        assert.equal(await view(page), "map", `still the map, ${where}`);
        assert.deepEqual(await kept(), expected, `focus still there, ${where}`);
        assert.equal(await mini(page).isVisible().catch(() => false), false, `no player for the dropped Play, ${where}`);
        assert.deepEqual(clips, [], `and still no clip, ${where}`);
        if (scenario === "End") assert.ok(await page.evaluate((end) => scrollY >= end - 1, bottom), `the page is still at its end, ${where}`);
        t.diagnostic(`delayed projection ${where}: ${scenario} during the flight won past the fallback and after the map drew; map view, focus kept, no clip`);
      } finally {
        await context.close();
      }
    }
  }
});

test("HERO-31: an uninterrupted keyboard Play that falls back to the List shows its focused video at once", { timeout: 300_000 }, async (t) => {
  // Accessibility review of 5cf1aaa: at 390 × 500, Enter on Dominical's Play with its pin panned away and the map's
  // drawing held past the 2.5 s fallback. The List's video took focus about 1,895 px (es-CR 2,040 px) below the
  // screen and stayed there until the next Tab.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic fallback focus clip", 2);
  const browser = await launchTestBrowser(t);
  const allow = { en: "Allow location check", "es-CR": "Permitir la verificación de ubicación" } as const;
  const playName = { en: "Play clip", "es-CR": "Reproducir video" } as const;
  async function reach(page: Page, target: Locator) {
    for (let n = 0; n < 65 && !(await active(target)); n++) await page.keyboard.press("Tab");
    assert.ok(await active(target), "reached with Tab");
  }
  for (const viewport of [{ width: 390, height: 500 }, PHONE]) {
    for (const locale of ["en", "es-CR"] as const) {
      for (const motion of ["no-preference", "reduce"] as const) {
        const where = `${locale} ${viewport.width}×${viewport.height} ${motion}`;
        await t.test(where, async () => {
          const context = await browser.newContext({ viewport, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: motion });
          try {
            if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
            // Where the video is at the very moment it takes focus, and every key pressed after Play.
            await context.addInitScript(() => {
              const state = { keys: [] as string[], atFocus: null as unknown, armed: false };
              Object.assign(window, { __hero31: state });
              addEventListener("keydown", (event) => { if (state.armed) state.keys.push(event.key); }, true);
              addEventListener("focusin", (event) => {
                if (!(event.target instanceof HTMLVideoElement) || state.atFocus) return;
                const box = event.target.getBoundingClientRect();
                state.atFocus = { top: box.top, bottom: box.bottom, scrollY };
              }, true);
            });
            const page = await context.newPage();
            page.setDefaultTimeout(8_000);
            await fakeGoogle(page);
            await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
            const clips = clipRequests(page);
            await page.goto(app, { waitUntil: "networkidle" });
            await settled(page);
            await reach(page, page.getByRole("button", { name: allow[locale], exact: true }));
            await page.keyboard.press("Enter");
            await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
            await settled(page);
            await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
            await settled(page);
            assert.equal(await pin(page, "dominical").count(), 0, `Dominical's pin is off the map, ${where}`);
            await reach(page, page.locator("[data-nearby='dominical']").getByRole("button", { name: playName[locale], exact: true }));
            const scrollBefore = await page.evaluate(() => scrollY);
            await page.evaluate(() => {
              (window as unknown as { __mapsNoDraw: boolean }).__mapsNoDraw = true;
              (window as unknown as { __hero31: { armed: boolean } }).__hero31.armed = true;
            });
            await page.keyboard.press("Enter");
            await page.waitForFunction(() => document.querySelector(".landing-map-frame")?.getAttribute("data-view") === "list"
              && document.activeElement?.matches("#landing-beach-preview video[src]"), undefined, { timeout: 6_000 });
            const geometry = () => page.evaluate(() => {
              const video = document.activeElement as HTMLVideoElement;
              const box = video.getBoundingClientRect();
              const style = getComputedStyle(video);
              const ring = style.outlineStyle === "none" ? 0 : Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
              // The visible screen ends at the top of the phone's fixed navigation, when it shows.
              const fixed = [...document.querySelectorAll<HTMLElement>("body *")].filter((element) => getComputedStyle(element).position === "fixed")
                .map((element) => element.getBoundingClientRect()).filter((rect) => rect.height > 0 && rect.top > innerHeight / 2 && rect.top < innerHeight);
              const floor = Math.min(innerHeight, ...fixed.map((rect) => rect.top));
              const hit = video.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
              return { tag: video.tagName, top: Math.round(box.top), bottom: Math.round(box.bottom), ring, floor: Math.round(floor), hit,
                focusVisible: video.matches(":focus-visible"), scrollY: Math.round(scrollY), playing: !video.paused };
            });
            const state = () => page.evaluate(() => (window as unknown as { __hero31: { keys: string[]; atFocus: { top: number; bottom: number; scrollY: number } } }).__hero31);
            const first = await state();
            const shown = await geometry();
            await page.waitForFunction(() => (document.activeElement as HTMLVideoElement | null)?.paused === false, undefined, { timeout: 6_000 });
            await delay(700);
            const later = await geometry();
            const keys = (await state()).keys;
            t.diagnostic(`fallback focus ${where}: before Play scrollY ${scrollBefore}; at focus ${JSON.stringify(first.atFocus)}; then ${JSON.stringify(shown)}; 700 ms later ${JSON.stringify(later)}; keys ${JSON.stringify(keys)}`);
            assert.deepEqual(keys, ["Enter"], `only the Enter on Play, ${where}`);
            const inView = (box: { top: number; bottom: number }, ring: number, floor: number) => box.top - ring >= 0 && box.bottom + ring <= floor;
            assert.ok(first.atFocus && inView(first.atFocus, shown.ring, shown.floor), `the video is on screen as it takes focus, ${where}: ${JSON.stringify(first.atFocus)} ${JSON.stringify(shown)}`);
            for (const [when, box] of [["right after", shown], ["700 ms later", later]] as const) {
              assert.ok(inView(box, box.ring, box.floor) && box.hit, `the focused video and its ring are on screen and uncovered ${when}, ${where}: ${JSON.stringify(box)}`);
            }
            assert.ok(later.focusVisible && later.playing, `focus shows on the playing video, ${where}`);
            assert.deepEqual(clips, [dominical], `one clip request, ${where}`);
            assert.equal(await page.locator("#landing-beach-preview video").getAttribute("src"), source(dominical));
          } finally {
            await context.close();
          }
        });
      }
    }
  }
});

test("map-world: Enter on a focused pin whose preview had no room opens it; focus that moved on stays", { timeout: 120_000 }, async (t) => {
  // Accessibility review of f8c6f69 (AC-32): at 320 × 640 with reduced motion and the pin near the bottom of the
  // screen, the focus rest opened a preview with no room; Enter then did nothing. And a player arriving after
  // a card's Play took focus even when the visitor had tabbed on meanwhile.
  const app = localUrl("APP_URL");
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic keyboard dwell clip", 30);
  await fixtures.publish("uvita", "Synthetic keyboard dwell Uvita clip", 1);
  const browser = await launchTestBrowser(t);
  const allow = { en: "Allow location check", "es-CR": "Permitir la verificación de ubicación" } as const;
  const playName = { en: "Play clip", "es-CR": "Reproducir video" } as const;
  async function reach(page: Page, target: Locator, key: string) {
    for (let n = 0; n < 30 && !(await active(target)); n++) await page.keyboard.press(key);
    assert.ok(await active(target), `reached with ${key}`);
  }
  for (const locale of ["en", "es-CR"] as const) {
    for (const scenario of ["rest, then Enter", "Enter at once"] as const) {
      const where = `${locale} 320px ${scenario}`;
      const context = await browser.newContext({ viewport: { width: 320, height: 640 }, locale: "en-US", isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      try {
        if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        await fakeGoogle(page);
        await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
        const clips = clipRequests(page);
        await page.goto(app, { waitUntil: "networkidle" });
        await settled(page);
        await reach(page, page.getByRole("button", { name: allow[locale], exact: true }), "Tab");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-map-view") === "area");
        await settled(page);
        const target = pin(page, "dominical");
        await reach(page, target, "Shift+Tab");
        // The top of the map in view, the focused pin whole on screen 8 px above its bottom edge.
        await target.evaluate((node) => window.scrollBy({ top: node.getBoundingClientRect().bottom - innerHeight + 8, behavior: "instant" }));
        if (scenario === "rest, then Enter") {
          await delay(475);
          assert.equal(await mini(page).isVisible().catch(() => false), false, `the rest's preview found no room, ${where}`);
        }
        assert.deepEqual(clips, [], `no clip before Enter, ${where}`);
        await page.keyboard.press("Enter");
        await miniIs(page, "Playa Dominical", dominical);
        await page.waitForFunction(() => document.activeElement?.id === "landing-mini-title");
        const heading = await page.locator("#landing-mini-title").evaluate((element) => {
          const box = element.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, height: innerHeight };
        });
        assert.ok(heading.top >= -1 && heading.bottom <= heading.height + 1, `the focused heading is on screen, ${where}: ${JSON.stringify(heading)}`);
        assert.equal(await mini(page).locator("video").evaluate((video: HTMLVideoElement) => video.paused && !video.autoplay), true, `the clip waits paused (reduced motion), ${where}`);
        t.diagnostic(`keyboard ${where}: the preview opened, focus on its heading, paused`);
      } finally {
        await context.close();
      }
    }
  }
  // Default motion, Dominical panned away: Enter on its card's Play, then Tab on before the map arrives. The
  // player opens, but focus stays where the visitor took it.
  for (const locale of ["en", "es-CR"] as const) {
    const context = await browser.newContext({ viewport: PHONE, locale: "en-US", reducedMotion: "no-preference" });
    try {
      if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      await fakeGoogle(page);
      await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 40.4, longitude: -3.7, accuracy: 25 });
      await page.goto(app, { waitUntil: "networkidle" });
      await settled(page);
      await page.getByRole("button", { name: allow[locale], exact: true }).click();
      await page.waitForFunction(() => Number(document.querySelector(".landing-map")?.getAttribute("data-map-zoom")) >= 10);
      await settled(page);
      await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(dx: number, dy: number): void } }).__fakeMap.dragBy(-900, 0));
      await settled(page);
      const play = page.locator("[data-nearby='dominical']").getByRole("button", { name: playName[locale], exact: true });
      await play.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      const moved = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80));
      await miniIs(page, "Playa Dominical", dominical);
      await delay(300);
      assert.equal(await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)), moved, `focus stayed where Tab took it, ${locale}`);
      assert.notEqual(await page.evaluate(() => document.activeElement?.id), "landing-mini-title");
      t.diagnostic(`keyboard ${locale} 390px: Enter on the card's Play, then Tab: the player opened and focus stayed on the next control`);
    } finally {
      await context.close();
    }
  }
});

test("HERO-9: a pending location never overrides the visitor, and the weekly read can fail safely", { timeout: 65_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const uvita = await fixtures.publish("uvita", "Synthetic pending clip", 1);
  const page = await browser.newPage({ viewport: DESKTOP, locale: "en-US" });
  page.setDefaultTimeout(8_000);
  await fakeGoogle(page);
  const location = await locationFixture(page, { latitude: 9.2512, longitude: -83.8643, accuracy: 25 }, { latitude: 48.86, longitude: 2.35, accuracy: 25 });
  await page.goto(app, { waitUntil: "networkidle" });
  await notNow(page);
  await expand(page);
  const locate = page.getByRole("button", { name: "Use my location", exact: true });
  // A beach chosen while Locating… wins over the late answer.
  await location.mode("pending");
  await locate.click();
  await bar(page).filter({ hasText: "Locating…" }).waitFor();
  await pin(page, "uvita").click();
  await miniIs(page, "Playa Chamon", uvita);
  await location.finish();
  await delay(300);
  await miniIs(page, "Playa Chamon", uvita);
  assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world");
  assert.equal(await bar(page).textContent(), "");
  await page.keyboard.press("Escape");
  await mini(page).waitFor({ state: "detached" });
  // Hiding the tab or leaving the page cancels a lookup.
  for (const [index, event] of ["visibilitychange", "pagehide"].entries()) {
    await locate.click();
    await bar(page).filter({ hasText: "Locating…" }).waitFor();
    await page.evaluate((hideEvent) => {
      const controls = (window as unknown as { locationFixture: { hidden: boolean; finish: () => void } }).locationFixture;
      controls.hidden = true;
      if (hideEvent === "visibilitychange") document.dispatchEvent(new Event(hideEvent));
      else window.dispatchEvent(new PageTransitionEvent(hideEvent));
      controls.hidden = false;
      controls.finish();
    }, event);
    await bar(page).filter({ hasText: "Locating…" }).waitFor({ state: "detached" });
    assert.equal(await locate.getAttribute("aria-disabled"), null);
    assert.equal(await location.calls(), 2 + index);
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world");
  }
  // Escape cancels Locating….
  await locate.click();
  await bar(page).filter({ hasText: "Locating…" }).waitFor();
  await page.keyboard.press("Escape");
  await bar(page).filter({ hasText: "Locating…" }).waitFor({ state: "detached" });
  await location.finish();
  assert.equal(await mapFrame(page).getAttribute("data-map-view"), "world");

  const fault = process.env.BEACHHERO_TEST_SHAKA_FAULT;
  assert.ok(fault, "Use the disposable launcher fault fixture");
  await writeFile(fault, JSON.stringify({ weekly: true }));
  try {
    await page.reload({ waitUntil: "networkidle" });
    await panel(page).getByRole("alert").waitFor();
    await expand(page);
    await pin(page, "dominical").click();
    await miniTitle(page).filter({ hasText: "Playa Dominical" }).waitFor();
    assert.equal(await mini(page).getAttribute("data-state"), "error");
    assert.equal(await videos(page).count(), 0);
    assert.equal(await mini(page).getByRole("link", { name: "Open this beach" }).getAttribute("href"), "/gallery?edit=1&beach=dominical");
  } finally {
    await writeFile(fault, "null");
  }
  await mini(page).getByRole("button", { name: "Try again" }).click();
  await page.waitForLoadState("networkidle");
  await expand(page);
  assert.match(await pin(page, "uvita").getAttribute("aria-label") ?? "", /1 Shaka this week/);
});

test("HERO-9: switching beaches aborts a pending lookup or Storage read", { timeout: 40_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const clip = await fixtures.publish("dominical", "Synthetic preview cancellation", 30);
  const renditionPath = fixtures.renditionPath(clip);
  const fault = process.env.BEACHHERO_TEST_SHAKA_FAULT;
  assert.ok(fault, "Use the disposable launcher fault fixture");
  const page = await browser.newPage({ viewport: DESKTOP, locale: "en-US" });
  await fakeGoogle(page);
  page.setDefaultTimeout(5_000);
  await page.goto(app, { waitUntil: "networkidle" });
  await notNow(page);
  await expand(page);

  async function waitForLog(entry: string, timeout: number) {
    const cutoff = performance.now() + timeout;
    while (performance.now() < cutoff) {
      const log = await readFile(`${fault}.log`, "utf8").catch(() => "");
      if (log.includes(entry)) return;
      await delay(30);
    }
    assert.fail(`Did not receive the cancellation event ${entry}`);
  }

  try {
    for (const phase of ["lookup", "storage"]) {
      await writeFile(fault, JSON.stringify({ landingCancel: { phase, id: clip, renditionPath } }));
      await pin(page, "dominical").click();
      await miniIs(page, "Playa Dominical", clip);
      await waitForLog(`landing-${phase}-started`, 2_500);
      await pin(page, "tamarindo").click();
      await waitForLog(`landing-${phase}-aborted`, 2_500);
      assert.equal(await videos(page).count(), 0);
      await miniTitle(page).filter({ hasText: "Tamarindo" }).waitFor();
    }
  } finally {
    await writeFile(fault, "null");
  }
});

test("HERO-10: the beach list replaces the map, with a message, if Google is blocked or refuses the key", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic fallback clip", 3);
  const clipIs = async (page: Page) => {
    await name(page).filter({ hasText: "Playa Dominical" }).waitFor();
    assert.equal(await panel(page).locator("video").getAttribute("src"), source(dominical));
  };

  const blocked = await newMobilePage(browser, { width: 320, height: 640 });
  await blocked.route("https://maps.googleapis.com/**", (route) => route.abort());
  await blocked.goto(app, { waitUntil: "networkidle" });
  await blocked.getByText(UNAVAILABLE, { exact: true }).waitFor();
  assert.equal(await blocked.locator(".landing-map-list button").count(), 5);
  assert.equal(await blocked.locator(".landing-map, .gm-style").count(), 0);
  assert.equal(await blocked.getByRole("group", { name: "Beach selector view" }).count(), 0, "no map toggle without a map");
  assert.equal(await question(blocked).count(), 0, "no question card without a map");
  await assertNoOverflow(blocked);
  await listBeach(blocked, "dominical").tap();
  await clipIs(blocked);

  const refused = await newMobilePage(browser, PHONE);
  await fakeGoogle(refused);
  await refused.goto(app, { waitUntil: "networkidle" });
  await cluster(refused).waitFor();
  // The list takes the map's place without moving the gallery on screen, so a tap on its way keeps its target.
  // The scroll and the failure come in the same task, before the page has had a scroll event for it.
  const gallery = () => refused.locator("#latest-heading").evaluate((heading) => Math.round(heading.getBoundingClientRect().top));
  const before = await refused.locator("#latest-heading").evaluate((heading) => {
    window.scrollTo({ top: heading.getBoundingClientRect().top + scrollY - 300, behavior: "instant" });
    const top = Math.round(heading.getBoundingClientRect().top);
    window.gm_authFailure?.();
    return top;
  });
  await refused.getByText(UNAVAILABLE, { exact: true }).waitFor();
  const after = await gallery();
  assert.ok(Math.abs(after - before) <= 1, `the gallery stays where it was on screen when the map fails (${before} → ${after})`);
  assert.equal(await refused.locator(".landing-map-list button").count(), 5);
  assert.equal(await refused.locator(".landing-map").count(), 0);
  assert.equal(await question(refused).count(), 0);
  await listBeach(refused, "dominical").tap();
  await clipIs(refused);
  await assertNoOverflow(refused);
});

test("HERO-10: zoomed in on the beaches found, no hidden beach takes focus and the map never scrolls", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const dominical = BEACH_PLACES.dominical.position;
  for (const viewport of [DESKTOP, PHONE]) {
    const page = await browser.newPage({ viewport, locale: "en-US", permissions: ["geolocation"], geolocation: { latitude: dominical.lat, longitude: dominical.lng, accuracy: 20 } });
    await fakeGoogle(page);
    await page.goto(app, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Use my location", exact: true }).click();
    await bar(page).filter({ hasText: "Showing Playa Dominical and Playa Chamon, near you." }).waitFor();
    // The bar can show a frame before the camera starts its flight, so wait for where the flight ends.
    await page.waitForFunction(() => Number(document.querySelector<HTMLElement>(".landing-map")?.dataset.mapZoom) >= 10, undefined, { timeout: 8_000 })
      .catch(() => assert.fail("the map zoomed in on the beaches"));
    await settled(page);
    // Zoomed in, the far beaches are out of sight: they have no button, not an invisible one that can take focus.
    assert.deepEqual(await pins(page).evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach")).sort()), ["dominical", "uvita"]);
    const checkFrame = async () => {
      const frame = await mapFrame(page).evaluate((element) => ({ left: element.scrollLeft, top: element.scrollTop,
        body: document.querySelector(".landing-map-body")?.scrollTop ?? 0 }));
      assert.deepEqual(frame, { left: 0, top: 0, body: 0 }, `the map does not scroll at ${viewport.width}px`);
    };
    const checkFocus = async () => {
      if (await page.evaluate(() => document.activeElement?.matches(".landing-map-pin"))) {
        const id = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.beach!);
        await assertReachable(page, [id], `focused at ${viewport.width}px`);
      }
    };
    await page.locator("#landing-beaches-heading").focus();
    for (let tabs = 0; tabs < 14; tabs++) { await page.keyboard.press("Tab"); await checkFocus(); await checkFrame(); }
    await page.locator("#landing-location-note").scrollIntoViewIfNeeded();
    for (let tabs = 0; tabs < 14; tabs++) { await page.keyboard.press("Shift+Tab"); await checkFocus(); await checkFrame(); }
    await page.close();
  }
});

test("HERO-10: a map that never loads or never draws shows the list, and focus does not get lost", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  for (const stall of ["script", "draw"] as const) {
    const page = await newMobilePage(browser, PHONE);
    await fakeGoogle(page, [], { stall });
    await page.goto(app, { waitUntil: "domcontentloaded" });
    await page.getByText("Loading the map", { exact: false }).first().waitFor();
    // One deadline for the script, the library and the first draw: never "Loading map" for good.
    await page.getByText(UNAVAILABLE, { exact: true }).waitFor({ timeout: 15_000 });
    assert.equal(await page.locator(".landing-map-list button").count(), 5, `${stall}: the list takes over`);
    assert.equal(await page.getByText("Loading the map", { exact: false }).count(), 0);
    assert.equal(await question(page).count(), 0);
    await page.close();
  }

  // Google refuses the key while the map has focus: focus moves to the heading above the list.
  const page = await newMobilePage(browser, PHONE);
  await fakeGoogle(page);
  await page.goto(app, { waitUntil: "networkidle" });
  await expand(page, "tap");
  await showBeach(page, "uvita", "tap");
  await pin(page, "uvita").focus();
  assert.ok(await active(pin(page, "uvita")));
  await page.evaluate(() => window.gm_authFailure?.());
  await page.getByText(UNAVAILABLE, { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "landing-beaches-heading", undefined, { timeout: 5_000 })
    .catch(() => { throw new Error("focus moves to the heading, not the top of the page"); });
});

test("HERO-10: a map opened in a background tab still loads when the visitor switches to it after the deadline", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, PHONE);
  await backgroundTab(page);
  await fakeGoogle(page);
  await page.goto(app, { waitUntil: "domcontentloaded" });
  await page.getByText("Loading the map", { exact: false }).first().waitFor();
  // No animation frame runs while hidden, so the first draw cannot happen: 12 s hidden must not count against it.
  await page.waitForTimeout(12_000);
  assert.equal(await page.getByText(UNAVAILABLE, { exact: true }).count(), 0, "a hidden tab is not a failed map");
  assert.equal(await cluster(page).count(), 0);
  await showTab(page);
  await cluster(page).waitFor({ timeout: 8_000 }).catch(() => { throw new Error("the Costa Rica marker appears once the tab is shown"); });
  assert.equal(await page.getByText(UNAVAILABLE, { exact: true }).count(), 0);
  assert.equal(await page.locator(".landing-map-list").count(), 0);
});

// Waits until the page has not scrolled for 6 frames in a row, then reads the tops of the preview's name, status
// and player in that same frame.
function settledBoxes(page: Page) {
  return page.evaluate(() => new Promise<{ heading: number; status: number; player: number; scrollY: number }>((resolve) => {
    let last = scrollY, still = 0;
    const tick = () => {
      still = scrollY === last ? still + 1 : 0;
      last = scrollY;
      if (still < 6) return requestAnimationFrame(tick);
      const root = document.querySelector("#landing-beach-preview")!;
      const top = (selector: string) => root.querySelector(selector)!.getBoundingClientRect().top;
      resolve({ heading: top("h3"), status: top("[role=status]"), player: top("video"), scrollY });
    };
    requestAnimationFrame(tick);
  }));
}

test("HERO-9: in the List view on a phone a tap puts the beach name and its status in view, above the player", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const id = await fixtures.publish("dominical", "Synthetic phone clip", 30);
  const page = await newMobilePage(browser, PHONE);
  await fakeGoogle(page);
  await page.goto(app, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "List", exact: true }).tap();
  // The tap starts a smooth scroll: the name and status are on screen once it has run (within a pixel of rounding).
  const inView = async (locator: Locator, what: string) => {
    const handle = await locator.elementHandle();
    assert.ok(handle, `${what} exists`);
    await page.waitForFunction((element) => {
      const box = element.getBoundingClientRect();
      return box.top >= -1 && box.bottom <= innerHeight + 1;
    }, handle, { timeout: 5_000 }).catch(async () => {
      throw new Error(`${what} is not on screen after the tap: ${JSON.stringify(await locator.boundingBox())} of ${page.viewportSize()?.height}`);
    });
    return (await locator.boundingBox())!;
  };

  await listBeach(page, "dominical").tap();
  await name(page).filter({ hasText: "Playa Dominical" }).waitFor();
  assert.equal(await panel(page).locator("video").getAttribute("src"), source(id));
  assert.equal(await mini(page).count(), 0, "the popover is map-only");
  await inView(name(page), "The beach name");
  await inView(panel(page).getByRole("status"), "The playback status");
  // The order is read in one frame once the smooth scroll has stopped. Read one box at a time while the page
  // still scrolled, a later box (the player) moved up by the scroll since the earlier ones were taken, and
  // could come out above them (main's CI run 47777045850).
  const boxes = await settledBoxes(page);
  assert.ok(boxes.heading < boxes.player && boxes.status < boxes.player, `The name and status sit above the player: ${JSON.stringify(boxes)}`);

  // A beach with no clip: the explanation is what the tap is for.
  await listBeach(page, "tamarindo").tap();
  await panel(page).getByText(/No clips at this beach received Shakas/).waitFor();
  await inView(name(page), "The empty beach's name");
  await inView(panel(page).getByRole("status"), "The empty beach's message");
});
