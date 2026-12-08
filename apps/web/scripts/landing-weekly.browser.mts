import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import type { Locator, Page } from "playwright";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS } from "../src/lib/landing-beach.ts";
import { assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { backgroundTab, fakeGoogle, mapsState, showTab } from "./lib/fake-google-maps.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { weeklyClipFixtures } from "./lib/weekly-clip-fixture.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const panel = (page: Page) => page.locator("#landing-beach-preview");
const listBeach = (page: Page, id: string) => page.locator(`.landing-map-list button[data-beach="${id}"]`);
const pin = (page: Page, id: string) => page.locator(`button.landing-map-pin[data-beach="${id}"]`);
const video = (page: Page) => panel(page).locator("video");
const source = (id: string) => `/api/landing-clip/${id}`;
const name = (page: Page) => panel(page).getByRole("heading", { level: 3 });

async function active(element: Locator) {
  return element.evaluate((node) => document.activeElement === node);
}

// The map refits after a viewport change and the labels move: wait until all five stop moving.
async function pinsStill(page: Page) {
  await page.waitForFunction(async () => {
    const read = () => [...document.querySelectorAll(".landing-map-pin")].map((pin) => { const box = pin.getBoundingClientRect(); return `${box.x},${box.y}`; }).join("|");
    const first = read();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return document.querySelectorAll(".landing-map-pin").length === 5 && first === read();
  }, undefined, { timeout: 5_000 });
}

// The status line says "Playing" only while a clip plays, and the synthetic clips last three seconds.
// Polling for that text can miss it when the machine stalls for a few seconds, so the page itself watches
// the status line from before the action that starts playback and answers once it has said so.
async function sawStatus(page: Page, text: string) {
  await page.evaluate((expected) => {
    const root = document.querySelector("#landing-beach-preview");
    const status = () => root?.querySelector("[role=status]")?.textContent;
    const now = () => status() === expected;
    const started = performance.now();
    const at = () => Math.round(performance.now() - started);
    // What happened since the watch began, so a failure says whether the key reached the player.
    const trail: string[] = [];
    const note = (what: string) => trail.push(`${at()}ms ${what}`);
    for (const type of ["keydown", "keyup", "pointerdown", "click"]) document.addEventListener(type, (event) => note(`${type} ${(event as KeyboardEvent).key ?? ""} on ${(event.target as Element)?.tagName}`), true);
    for (const type of ["play", "playing", "pause", "ended", "waiting", "canplay", "loadedmetadata", "stalled", "error", "emptied"]) document.addEventListener(type, () => note(type), true);
    (window as unknown as { __statusSeen: Promise<void> }).__statusSeen = new Promise<void>((resolve, reject) => {
      if (!root) return reject(new Error("The beach preview is missing"));
      if (now()) return resolve();
      const watcher = new MutationObserver(() => { note(`status "${status()}"`); if (now()) { watcher.disconnect(); clearTimeout(giveUp); resolve(); } });
      const giveUp = setTimeout(() => {
        watcher.disconnect();
        const player = root.querySelector("video");
        reject(new Error(`The preview never said "${expected}": status "${status()}", player ${player
          ? JSON.stringify({ paused: player.paused, ready: player.readyState, network: player.networkState, time: player.currentTime, error: player.error?.code ?? null, connected: player.isConnected })
          : "missing"}, active ${document.activeElement?.tagName}; ${trail.join("; ")}`));
      }, 8_000);
      watcher.observe(root, { childList: true, characterData: true, subtree: true });
    });
    // A rejection nobody has awaited yet is not an error.
    (window as unknown as { __statusSeen: Promise<void> }).__statusSeen.catch(() => undefined);
  }, text);
  return () => page.evaluate(() => (window as unknown as { __statusSeen: Promise<void> }).__statusSeen);
}

// With a clip open the preview is at its tallest: it stays on the map and no beach button is under it.
async function assertCardClear(page: Page, where: string) {
  await page.waitForFunction(() => {
    const map = document.querySelector(".landing-map")!.getBoundingClientRect();
    const card = document.querySelector("#landing-beach-preview")!.getBoundingClientRect();
    const pins = [...document.querySelectorAll(".landing-map-pin")].map((button) => button.getBoundingClientRect());
    return card.top >= map.top - 0.5 && card.bottom <= map.bottom + 0.5 && card.left >= map.left - 0.5 && card.right <= map.right + 0.5
      && pins.length === 5 && pins.every((box) => box.right <= card.left || box.left >= card.right || box.bottom <= card.top || box.top >= card.bottom);
  }, undefined, { timeout: 5_000 }).catch(async () => {
    if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/card-${where.replace(/\W+/g, "-")}.png` });
    const boxes = await page.evaluate(() => {
      const round = (box: DOMRect) => [box.left, box.top, box.right, box.bottom].map(Math.round);
      return { map: round(document.querySelector(".landing-map")!.getBoundingClientRect()), card: round(document.querySelector("#landing-beach-preview")!.getBoundingClientRect()),
        pins: [...document.querySelectorAll(".landing-map-pin")].map((button) => round(button.getBoundingClientRect())) };
    });
    throw new Error(`The preview covers no beach button, ${where}: ${JSON.stringify(boxes)}`);
  });
}

async function clipIs(page: Page, beach: string, id: string) {
  await name(page).filter({ hasText: beach }).waitFor();
  assert.equal(await video(page).count(), 1);
  assert.equal(await video(page).getAttribute("src"), source(id));
}

test("HERO-9: framed poster, bilingual touch targets, and stable list and player", { timeout: 95_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic Dominical weekly clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic Uvita weekly clip", 1);
  const page = await newMobilePage(browser, PHONE);
  await fakeGoogle(page);
  const requested: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/landing-clip/")) requested.push(request.url()); });
  await page.goto(app, { waitUntil: "networkidle" });
  assert.deepEqual(requested, []);
  assert.equal(await video(page).count(), 0);
  assert.deepEqual(await page.locator(".landing-map-pin").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach"))),
    [...LANDING_BEACH_IDS]);

  for (const locale of ["en", "es-CR"]) {
    if (locale === "es-CR") {
      await page.getByRole("button", { name: "Español", exact: true }).click();
      await page.waitForFunction(() => document.documentElement.lang === "es-CR");
    }
    for (const viewport of [{ width: 320, height: 750 }, { width: 375, height: 812 }, PHONE, DESKTOP]) {
      await page.setViewportSize(viewport);
      await assertNoOverflow(page);
      // The map refits and the labels move after a resize, so wait for them to settle on the map.
      await pinsStill(page);
      await page.waitForFunction(() => {
        const map = document.querySelector(".landing-map")?.getBoundingClientRect();
        const pins = [...document.querySelectorAll(".landing-map-pin")].map((pin) => pin.getBoundingClientRect());
        return Boolean(map) && pins.length === 5 && pins.every((box) => map && box.left >= map.left - 0.5 && box.right <= map.right + 0.5 && box.top >= map.top - 0.5 && box.bottom <= map.bottom + 0.5);
      }, undefined, { timeout: 5_000 }).catch(() => { throw new Error(`Every beach label is fully on the map at ${viewport.width}px`); });
      const languagePicker = page.locator("header .language-options");
      assert.equal(await languagePicker.getByRole("button", { name: locale === "en" ? "English" : "Español", exact: true }).getAttribute("aria-pressed"), "true");
      assert.deepEqual(await languagePicker.locator("img").evaluateAll((images) => images.map((image) => image.getAttribute("src"))),
        ["/coastal/flag-us.svg", "/coastal/flag-cr.svg"]);
      for (const button of await languagePicker.getByRole("button").all()) {
        const target = await button.boundingBox();
        assert.ok(target && target.width >= 44 && target.height >= 44);
      }
      const art = await page.locator(".landing-map").boundingBox();
      const dock = await panel(page).boundingBox();
      assert.ok(art && dock);
      assert.ok(dock.x >= art.x && dock.y >= art.y && dock.x + dock.width <= art.x + art.width &&
        dock.y + dock.height <= art.y + art.height, "The preview floats over the same full Google map");
      if (viewport.width === DESKTOP.width) assert.ok(art.height >= 520);
      // ...and the beaches are never hidden under it.
      for (const id of LANDING_BEACH_IDS) {
        const box = await pin(page, id).boundingBox();
        assert.ok(box && (box.x + box.width <= dock.x || box.x >= dock.x + dock.width || box.y + box.height <= dock.y || box.y >= dock.y + dock.height),
          `${id} is clear of the preview at ${viewport.width}px`);
      }
      const poster = page.locator(".landing-poster img");
      assert.ok(await poster.evaluate(async (image: HTMLImageElement) => { await image.decode(); return image.currentSrc.endsWith(".webp"); }));
      if (viewport.width === PHONE.width) {
        const primary = await page.locator(".landing-open-app").boundingBox();
        assert.ok(primary && primary.y >= 0 && primary.y + primary.height <= PHONE.height);
      }
      const [a, b] = await Promise.all([pin(page, "dominical").boundingBox(), pin(page, "uvita").boundingBox()]);
      assert.ok(a && b && a.width >= 44 && a.height >= 44 && b.width >= 44 && b.height >= 44);
      // Neighbouring labels sit side by side or one above the other, never overlapping.
      assert.ok(a.y + a.height + 8 <= b.y || b.y + b.height + 8 <= a.y || a.x + a.width + 8 <= b.x || b.x + b.width + 8 <= a.x,
        "The neighboring beach buttons must have distinct touch areas");
    }
  }
  await page.setViewportSize(PHONE);
  const pinTouches: unknown[] = [];
  await page.exposeFunction("recordPinTouch", (...details: unknown[]) => { pinTouches.push(details); });
  await page.evaluate(() => {
    document.addEventListener("pointerdown", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(".landing-map-pin");
      if (!button) return;
      const record = (window as unknown as { recordPinTouch: (beach: string | undefined, pointer: string, trusted: boolean) => void }).recordPinTouch;
      record(button.dataset.beach, event.pointerType, event.isTrusted);
    });
  });
  async function tapAdjacentPin(id: string, edge: "top" | "bottom") {
    const button = pin(page, id);
    await pinsStill(page);
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44);
    await page.touchscreen.tap(box.x + box.width / 2, edge === "bottom" ? box.y + box.height - 5 : box.y + 5);
  }
  await tapAdjacentPin("dominical", "bottom");
  await clipIs(page, "Playa Dominical", dominical);
  await assertCardClear(page, "on a phone");
  await page.setViewportSize({ width: 320, height: 750 });
  await assertCardClear(page, "on the narrowest phone");
  await page.setViewportSize(PHONE);
  await assertCardClear(page, "back on a phone");
  if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/phone-clip-over-map.png` });
  await page.setViewportSize(DESKTOP);
  await assertCardClear(page, "on a desktop");
  if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/desktop-clip-over-map.png` });
  await page.setViewportSize(PHONE);
  await assertCardClear(page, "on a phone again");
  await panel(page).getByText("En reproducción · Playa Dominical", { exact: true }).waitFor();
  const previous = await video(page).elementHandle();
  assert.ok(previous);
  assert.deepEqual(await previous.evaluate((element: HTMLVideoElement) => [element.muted, element.playsInline, element.controls, element.loop]),
    [true, true, true, false]);
  await tapAdjacentPin("uvita", "top");
  await clipIs(page, "Playa Chamon", uvita);
  assert.deepEqual(pinTouches, [["dominical", "touch", true], ["uvita", "touch", true]]);
  assert.deepEqual(await previous.evaluate((element: HTMLVideoElement) => [element.paused, element.hasAttribute("src")]), [true, false]);
  await panel(page).getByText("En reproducción · Playa Chamon", { exact: true }).waitFor();
  const selected = await video(page).elementHandle();
  assert.ok(selected);
  await selected.evaluate((element: HTMLVideoElement) => { element.pause(); element.currentTime = 0.5; });
  await page.getByRole("button", { name: "Lista", exact: true }).tap();
  assert.equal(await page.locator(".landing-map-list button").count(), 5);
  // The list is what is on screen: the hidden map takes its beach buttons away once it reports zero size.
  assert.equal(await listBeach(page, "uvita").getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "English", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.lang === "en");
  assert.deepEqual(await selected.evaluate((element: HTMLVideoElement) => [element.isConnected, element.paused, element.currentTime]), [true, true, 0.5]);
  await page.getByRole("button", { name: "Map", exact: true }).tap();
  assert.equal(await pin(page, "uvita").getAttribute("aria-pressed"), "true");
  const uvitaPlaying = await sawStatus(page, "Playing · Playa Chamon");
  await selected.evaluate((element: HTMLVideoElement) => { void element.play().catch(() => {}); });
  await uvitaPlaying();
  await page.getByRole("button", { name: "Español", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.lang === "es-CR");
  assert.ok(await selected.evaluate((element: HTMLVideoElement) => element.isConnected && element.currentTime >= 0.5));
  await page.getByRole("button", { name: "English", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.lang === "en");
  await pin(page, "tamarindo").tap();
  await panel(page).getByText(/No clips at this beach received Shakas/).waitFor();
  assert.equal(await video(page).count(), 0);
  assert.equal(await panel(page).getByRole("link", { name: "Find footage here" }).getAttribute("href"), "/gallery?edit=1&beach=tamarindo");
  await panel(page).getByRole("button", { name: "Close beach preview" }).tap();
  assert.equal(await pin(page, "tamarindo").getAttribute("aria-pressed"), "false");
  assert.ok(await active(pin(page, "tamarindo")));
});

test("HERO-9: hover, keyboard, reduced motion, and a withdrawn weekly clip", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic keyboard clip", 30);
  const uvita = await fixtures.publish("uvita", "Synthetic withdrawn clip", 1);
  let page = await browser.newPage({ viewport: DESKTOP, reducedMotion: "reduce" });
  await fakeGoogle(page);
  page.setDefaultTimeout(8_000);
  await page.goto(app);
  await pin(page, "dominical").hover();
  await clipIs(page, "Playa Dominical", dominical);
  assert.equal(await video(page).evaluate((element: HTMLVideoElement) => element.paused && !element.autoplay), true);
  await page.locator(".landing-pin-hint").hover();
  await clipIs(page, "Playa Dominical", dominical);
  await pin(page, "dominical").click();
  await pin(page, "uvita").hover();
  await delay(260);
  await clipIs(page, "Playa Dominical", dominical);
  await page.keyboard.press("Escape");
  await video(page).waitFor({ state: "detached" });

  // Exercise pure keyboard navigation in a new document. Native media
  // controls can retain pointer focus after a hover interaction.
  await page.close();
  page = await browser.newPage({ viewport: DESKTOP, reducedMotion: "reduce" });
  await fakeGoogle(page);
  page.setDefaultTimeout(8_000);
  await page.goto(app);
  for (let presses = 0; presses < 20 && !await active(pin(page, "dominical")); presses++) await page.keyboard.press("Tab");
  assert.ok(await active(pin(page, "dominical")));
  await clipIs(page, "Playa Dominical", dominical);
  await page.keyboard.press("Enter");
  assert.ok(await active(name(page)));
  await page.keyboard.press("Tab");
  assert.ok(await active(video(page)));
  const playing = await sawStatus(page, "Playing · Playa Dominical");
  await page.keyboard.press("Space");
  await playing();
  await page.keyboard.press("Escape");
  await video(page).waitFor({ state: "detached" });
  assert.ok(await active(pin(page, "dominical")));
  assert.equal(await pin(page, "dominical").getAttribute("aria-pressed"), "false");

  await fixtures.beginDeletion(uvita);
  await page.mouse.move(0, 0);
  await pin(page, "uvita").hover();
  await clipIs(page, "Playa Chamon", uvita);
  assert.equal(await video(page).evaluate((element: HTMLVideoElement) => element.paused), true);
  await video(page).evaluate((element: HTMLVideoElement) => { void element.play().catch(() => {}); });
  await panel(page).getByText(/This clip is unavailable/).waitFor();
  assert.equal(await video(page).count(), 0);
  assert.equal(await panel(page).getByRole("link", { name: "Open clip" }).count(), 0);
  assert.equal(await panel(page).getByRole("link", { name: "Find footage here" }).getAttribute("href"), "/gallery?edit=1&beach=uvita");
});

test("HERO-9: keyboard focus during hover intent keeps the same clip playable", { timeout: 35_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const id = await fixtures.publish("dominical", "Synthetic mixed-input clip", 30);
  const page = await browser.newPage({ viewport: DESKTOP });
  await fakeGoogle(page);
  page.setDefaultTimeout(8_000);
  await page.clock.install();
  await page.goto(app);
  const previousPin = pin(page, "santa-teresa");
  for (let presses = 0; presses < 20 && !await active(previousPin); presses++) await page.keyboard.press("Tab");
  assert.ok(await active(previousPin));
  await name(page).filter({ hasText: "Santa Teresa" }).waitFor();
  const target = pin(page, "dominical");
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  assert.ok(box);
  const hover = () => page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500));

  // Establish that this mouse position really schedules a delayed selection.
  await hover();
  await page.clock.runFor(100);
  assert.equal(await video(page).count(), 0);
  await page.clock.runFor(110);
  await clipIs(page, "Playa Dominical", id);
  assert.ok(await active(previousPin), "Mouse hover must not move keyboard focus");
  await page.keyboard.press("Escape");
  assert.equal(await video(page).count(), 0);
  assert.equal(await name(page).textContent(), "Beach preview");
  await page.mouse.move(0, 0);

  await hover();
  await page.clock.runFor(100);
  assert.equal(await video(page).count(), 0);
  await page.keyboard.press("Tab");
  assert.ok(await active(target));
  await clipIs(page, "Playa Dominical", id);
  const player = await video(page).elementHandle();
  assert.ok(player);
  await page.clock.runFor(250);
  assert.ok(await player.evaluate((element) => element.isConnected), "The same player must remain connected");
  assert.equal(await player.getAttribute("src"), source(id));
  assert.ok(await active(target));
  await page.clock.resume();
  await page.waitForFunction(({ element, url }) => element.currentSrc === url && element.readyState >= 2 && element.currentTime > 0,
    { element: player, url: new URL(source(id), app).href });
  assert.equal(await player.evaluate((element: HTMLVideoElement) => element.error), null);
});

test("HERO-9: location runs once per press and the weekly read can fail safely", { timeout: 65_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const id = await fixtures.publish("dominical", "Synthetic location match clip", 30);
  const page = await browser.newPage({ viewport: DESKTOP, permissions: ["geolocation"] });
  await fakeGoogle(page);
  page.setDefaultTimeout(8_000);
  const near = { latitude: 9.251234567, longitude: -83.864321987, accuracy: 25 };
  const far = { latitude: 48.862345671, longitude: 2.352345679, accuracy: 25 };
  await page.addInitScript(({ near, far }) => {
    const controls: { calls: number; mode: string; hidden: boolean; finish?: () => void } =
      { calls: 0, mode: "near", hidden: false };
    Object.assign(window, { locationFixture: controls });
    Object.defineProperty(document, "visibilityState", { get: () => controls.hidden ? "hidden" : "visible" });
    Object.defineProperty(navigator, "geolocation", { value: {
      watchPosition() { throw new Error("Unexpected watchPosition"); },
      getCurrentPosition(success: PositionCallback, error: PositionErrorCallback, options: PositionOptions) {
        controls.calls++;
        if (options.maximumAge !== 0 || options.timeout !== 10_000 || options.enableHighAccuracy !== false) {
          throw new Error("Incorrect location request options");
        }
        const state = controls.mode;
        const finish = () => {
          if (state === "denied" || state === "timeout" || state === "unavailable") {
            error({ code: state === "denied" ? 1 : state === "timeout" ? 3 : 2 } as GeolocationPositionError);
          } else {
            const coords = state === "far" ? far : state === "imprecise" ? { ...near, accuracy: 26_000 } : near;
            success({ coords } as GeolocationPosition);
          }
        };
        if (state === "pending") controls.finish = finish;
        else queueMicrotask(finish);
      },
    } });
  }, { near, far });
  const requests: { url: string; method: string; content: string }[] = [];
  const readings = new Set([...Object.values(near), ...Object.values(far)].filter((value) => value !== 25).map(String));
  page.on("request", (request) => requests.push({ url: request.url(), method: request.method(),
    content: JSON.stringify([request.headers(), request.postData()]) }));
  await page.goto(app);
  const calls = () => page.evaluate(() => (window as unknown as { locationFixture: { calls: number } }).locationFixture.calls);
  assert.equal(await calls(), 0);
  await pin(page, "uvita").hover();
  await pin(page, "tamarindo").click();
  assert.equal(await calls(), 0);
  const locate = page.getByRole("button", { name: "Use my location", exact: true });
  await locate.click();
  assert.equal(await calls(), 1);
  await page.getByText("Nearest listed beach: Playa Dominical.", { exact: true }).waitFor();
  assert.equal(await page.locator(".landing-map").getAttribute("data-centered-beach"), "dominical");
  assert.ok(await active(locate));
  assert.equal(await video(page).count(), 0);
  assert.equal(await panel(page).getByRole("link", { name: "Open clip" }).count(), 0);
  assert.ok(!requests.some(({ url }) => url.endsWith(source(id)) || new URL(url).searchParams.has("beach")));
  const playing = await sawStatus(page, "Playing · Playa Dominical");
  await panel(page).getByRole("button", { name: "Play clip", exact: true }).click();
  await clipIs(page, "Playa Dominical", id);
  await playing();

  for (const [index, [mode, expected]] of Object.entries({ far: /No supported beach/, denied: /access denied/,
    timeout: /request timed out/, unavailable: /Location is unavailable/, imprecise: /too imprecise/ }).entries()) {
    await page.evaluate((next) => { (window as unknown as { locationFixture: { mode: string } }).locationFixture.mode = next; }, mode);
    await locate.click();
    await page.locator(".landing-location [role='status']").filter({ hasText: expected }).waitFor();
    assert.equal(await calls(), index + 2);
    assert.equal(await page.locator(".landing-map button[aria-pressed='true']").count(), 0);
    // The map refits the whole coast after a failed lookup, and the labels return with it.
    await page.waitForFunction(() => document.querySelectorAll(".landing-map-pin").length === 5);
    assert.equal(await video(page).count(), 0);
  }
  await page.evaluate(() => { (window as unknown as { locationFixture: { mode: string } }).locationFixture.mode = "pending"; });
  await locate.click();
  await pin(page, "uvita").click();
  await page.evaluate(() => (window as unknown as { locationFixture: { finish: () => void } }).locationFixture.finish());
  await name(page).filter({ hasText: "Playa Chamon" }).waitFor();
  assert.equal(await calls(), 7);
  for (const [index, event] of ["visibilitychange", "pagehide"].entries()) {
    await locate.click();
    await page.getByText("Locating…", { exact: true }).waitFor();
    await page.evaluate((hideEvent) => {
      const controls = (window as unknown as { locationFixture: { hidden: boolean; finish: () => void } }).locationFixture;
      controls.hidden = true;
      if (hideEvent === "visibilitychange") document.dispatchEvent(new Event(hideEvent));
      else window.dispatchEvent(new PageTransitionEvent(hideEvent));
      controls.hidden = false;
      controls.finish();
    }, event);
    await page.getByText("Locating…", { exact: true }).waitFor({ state: "hidden" });
    assert.equal(await locate.getAttribute("aria-disabled"), null);
    assert.equal(await calls(), 8 + index);
    assert.equal(await name(page).textContent(), "Playa Chamon");
    assert.equal(await video(page).count(), 0);
  }
  const clipReads = () => requests.filter(({ url }) => url.endsWith(source(id))).length;
  const beforeMatch = clipReads();
  await page.evaluate(() => { (window as unknown as { locationFixture: { mode: string } }).locationFixture.mode = "near"; });
  await locate.click();
  await page.getByText("Nearest listed beach: Playa Dominical.", { exact: true }).waitFor();
  assert.equal(await calls(), 10);
  assert.equal(await video(page).count(), 0);
  assert.equal(clipReads(), beforeMatch);
  const replaying = await sawStatus(page, "Playing · Playa Dominical");
  await pin(page, "dominical").click();
  await clipIs(page, "Playa Dominical", id);
  await replaying();
  // Playback can reuse bytes from the earlier explicit Play in this document.
  assert.equal(new URL(page.url()).search, "");
  assert.ok(beforeMatch > 0, "The clip is requested after explicit Play");
  // Everything stays on the app except the one Maps script request, which carries no coordinates.
  assert.ok(requests.every(({ url, method }) => (new URL(url).origin === app || new URL(url).origin === "https://maps.googleapis.com") && method === "GET"));
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).length), 0);
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.cookie]));
  for (const reading of readings) assert.ok(!storage.includes(reading) &&
    !requests.some(({ url, content }) => url.includes(reading) || content.includes(reading)), "Coordinates must stay on the device");
  await page.reload();
  assert.equal(await calls(), 0);
  assert.equal(await page.locator(".landing-map button[aria-pressed='true']").count(), 0);
  await page.evaluate(() => { (window as unknown as { locationFixture: { mode: string } }).locationFixture.mode = "pending"; });
  await locate.click();
  await page.getByText("Locating…", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByText("Locating…", { exact: true }).waitFor({ state: "hidden" });
  await page.evaluate(() => (window as unknown as { locationFixture: { finish: () => void } }).locationFixture.finish());
  assert.equal(await calls(), 1);
  assert.equal(await page.locator(".landing-map button[aria-pressed='true']").count(), 0);
  assert.equal(await video(page).count(), 0);

  const fault = process.env.BEACHHERO_TEST_SHAKA_FAULT;
  assert.ok(fault, "Use the disposable launcher fault fixture");
  await writeFile(fault, JSON.stringify({ weekly: true }));
  try {
    await page.reload();
    await panel(page).getByRole("alert").waitFor();
    await pin(page, "dominical").waitFor();
    assert.equal(await page.locator(".landing-map-pin").count(), 5);
    await pin(page, "dominical").click();
    assert.equal(await video(page).count(), 0);
    assert.equal(await panel(page).getByRole("link", { name: "Find footage here" }).getAttribute("href"), "/gallery?edit=1&beach=dominical");
  } finally {
    await writeFile(fault, "null");
  }
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await pin(page, "dominical").getByText("Playa Dominical", { exact: true }).waitFor();
  assert.match(await pin(page, "dominical").getAttribute("aria-label") ?? "", /1 Shaka this week/);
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
  const page = await browser.newPage({ viewport: DESKTOP });
  await fakeGoogle(page);
  page.setDefaultTimeout(5_000);
  await page.goto(app);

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
      await clipIs(page, "Playa Dominical", clip);
      await waitForLog(`landing-${phase}-started`, 2_500);
      await pin(page, "tamarindo").click();
      await waitForLog(`landing-${phase}-aborted`, 2_500);
      assert.equal(await video(page).count(), 0);
      assert.equal(await name(page).textContent(), "Tamarindo");
    }
  } finally {
    await writeFile(fault, "null");
  }
});

const UNAVAILABLE = "The map is not available right now. Choose a beach from the list; everything else still works.";

test("HERO-10: the homepage map is a styled Google map of the surf beaches only", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, PHONE);
  const requests: URL[] = [];
  await fakeGoogle(page, requests);
  const artwork: string[] = [];
  page.on("request", (request) => { if (request.url().includes("costa-rica-coast")) artwork.push(request.url()); });
  await page.goto(app, { waitUntil: "networkidle" });

  // One real Maps script, loaded once, with the page's language and the browser key.
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get("key"), "synthetic-maps-test-key");
  assert.equal(requests[0].searchParams.get("language"), "en");
  assert.equal(requests[0].searchParams.get("loading"), "async");
  assert.deepEqual(artwork, [], "the drawn coastline is gone");
  assert.equal(await page.locator(".landing-map-art, .landing-map-dock-line").count(), 0);

  // Only the five surf beaches are marked; the base map hides everything else and cannot leave the coast.
  const region = page.getByRole("region", { name: "Map of beaches" });
  await region.waitFor();
  assert.deepEqual(await page.locator(".landing-map-pin").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach"))),
    [...LANDING_BEACH_IDS]);
  const state = await mapsState(page);
  assert.equal(state.options.length, 1);
  const options = state.options[0] as { mapId?: string; gestureHandling: string; disableDefaultUI: boolean; minZoom: number; maxZoom: number;
    restriction: { latLngBounds: { north: number; south: number } }; styles: { featureType?: string; stylers: { visibility?: string }[] }[] };
  assert.equal(options.mapId, undefined, "cloud styling is not required");
  assert.equal(options.gestureHandling, "cooperative", "a phone can still scroll past the map");
  assert.ok(options.restriction.latLngBounds.north < 12 && options.restriction.latLngBounds.south > 7);
  for (const feature of ["poi", "transit", "road", "administrative.locality", "administrative.neighborhood"]) {
    assert.ok(options.styles.some((rule) => rule.featureType === feature && rule.stylers.some((style) => style.visibility === "off")), `${feature} is hidden`);
  }
  assert.equal(state.overlays, 1);

  // Keyboard: a beach button has a visible focus ring and opens its preview.
  await page.locator("#landing-beaches-heading").focus();
  for (let tabs = 0; tabs < 12 && !(await active(pin(page, "tamarindo"))); tabs++) await page.keyboard.press("Tab");
  assert.ok(await active(pin(page, "tamarindo")));
  assert.notEqual(await pin(page, "tamarindo").evaluate((button) => getComputedStyle(button).outlineStyle), "none");
  await page.keyboard.press("Enter");
  await name(page).filter({ hasText: "Tamarindo" }).waitFor();
  assert.equal(await pin(page, "tamarindo").getAttribute("aria-pressed"), "true");
  await assertNoOverflow(page);

  // Spanish keeps the same map and renames it.
  await page.getByRole("button", { name: "Español", exact: true }).click();
  await page.getByRole("region", { name: "Mapa de playas" }).waitFor();
  assert.equal((await mapsState(page)).options.length, 1);
  assert.equal(requests.length, 1);
});

test("HERO-10: the beach list replaces the map, with a message, if Google is blocked or refuses the key", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const dominical = await fixtures.publish("dominical", "Synthetic fallback clip", 3);

  const blocked = await newMobilePage(browser, { width: 320, height: 640 });
  await blocked.route("https://maps.googleapis.com/**", (route) => route.abort());
  await blocked.goto(app, { waitUntil: "networkidle" });
  await blocked.getByText(UNAVAILABLE, { exact: true }).waitFor();
  assert.equal(await blocked.locator(".landing-map-list button").count(), 5);
  assert.equal(await blocked.locator(".landing-map, .gm-style").count(), 0);
  assert.equal(await blocked.getByRole("group", { name: "Beach selector view" }).count(), 0, "no map toggle without a map");
  await assertNoOverflow(blocked);
  await listBeach(blocked, "dominical").tap();
  await clipIs(blocked, "Playa Dominical", dominical);

  const refused = await newMobilePage(browser, PHONE);
  await fakeGoogle(refused);
  await refused.goto(app, { waitUntil: "networkidle" });
  await pin(refused, "uvita").waitFor();
  await refused.evaluate(() => window.gm_authFailure?.());
  await refused.getByText(UNAVAILABLE, { exact: true }).waitFor();
  assert.equal(await refused.locator(".landing-map-list button").count(), 5);
  assert.equal(await refused.locator(".landing-map").count(), 0);
  await listBeach(refused, "dominical").tap();
  await clipIs(refused, "Playa Dominical", dominical);
  await assertNoOverflow(refused);
});

test("HERO-10: after the map zooms, no hidden beach takes focus and the map never scrolls", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const dominical = BEACH_PLACES.dominical.position;
  for (const viewport of [DESKTOP, PHONE]) {
    const page = await browser.newPage({ viewport, permissions: ["geolocation"], geolocation: { latitude: dominical.lat, longitude: dominical.lng, accuracy: 20 } });
    await fakeGoogle(page);
    await page.goto(app, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Use my location", exact: true }).click();
    await page.getByText("Nearest listed beach: Playa Dominical.", { exact: true }).waitFor();
    assert.equal(await page.locator(".landing-map").getAttribute("data-centered-beach"), "dominical");
    await pin(page, "dominical").waitFor();
    assert.ok((await mapsState(page)).zooms.some((zoom) => zoom >= 10), "the map zoomed in on the beach");
    // Zoomed in, the far beaches are out of sight: they have no button, not an invisible one that can take focus.
    await page.waitForFunction(() => document.querySelectorAll(".landing-map-pin").length < 5, undefined, { timeout: 5_000 })
      .catch(() => { throw new Error("beaches out of sight have no button"); });
    const checkFrame = async () => {
      const frame = await page.locator(".landing-map").evaluate((element) => ({ left: element.scrollLeft, top: element.scrollTop,
        body: document.querySelector(".landing-map-body")?.scrollTop ?? 0 }));
      assert.deepEqual(frame, { left: 0, top: 0, body: 0 }, `the map does not scroll at ${viewport.width}px`);
    };
    const checkFocus = async () => {
      const where = await page.evaluate(() => {
        const focused = document.activeElement;
        if (!focused?.matches(".landing-map-pin")) return null;
        const map = document.querySelector(".landing-map")!.getBoundingClientRect();
        const card = document.querySelector("#landing-beach-preview")!.getBoundingClientRect();
        const box = focused.getBoundingClientRect();
        return { inside: box.left >= map.left - 1 && box.top >= map.top - 1 && box.right <= map.right + 1 && box.bottom <= map.bottom + 1,
          underCard: box.left < card.right && box.right > card.left && box.top < card.bottom && box.bottom > card.top };
      });
      if (where) assert.deepEqual(where, { inside: true, underCard: false }, "a focused beach is fully visible and not covered");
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
    await page.close();
  }

  // Google refuses the key while a beach button has focus: focus moves to the heading above the list.
  const page = await newMobilePage(browser, PHONE);
  await fakeGoogle(page);
  await page.goto(app, { waitUntil: "networkidle" });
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
  assert.equal(await page.locator(".landing-map-pin").count(), 0);
  await showTab(page);
  await page.waitForFunction(() => document.querySelectorAll(".landing-map-pin").length === 5, undefined, { timeout: 8_000 })
    .catch(() => { throw new Error("the five beaches appear once the tab is shown"); });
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

test("HERO-9: on a phone a tap puts the beach name and its status in view, above the player", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const id = await fixtures.publish("dominical", "Synthetic phone clip", 30);
  const page = await newMobilePage(browser, PHONE);
  await fakeGoogle(page);
  await page.goto(app, { waitUntil: "networkidle" });
  await pinsStill(page);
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

  await pin(page, "dominical").tap();
  await clipIs(page, "Playa Dominical", id);
  await inView(name(page), "The beach name");
  await inView(panel(page).getByRole("status"), "The playback status");
  // The order is read in one frame once the smooth scroll has stopped. Read one box at a time while the page
  // still scrolled, a later box (the player) moved up by the scroll since the earlier ones were taken, and
  // could come out above them (main's CI run 47777045850).
  const boxes = await settledBoxes(page);
  assert.ok(boxes.heading < boxes.player && boxes.status < boxes.player, `The name and status sit above the player: ${JSON.stringify(boxes)}`);

  // A beach with no clip: the explanation is what the tap is for.
  await pin(page, "tamarindo").tap();
  await panel(page).getByText(/No clips at this beach received Shakas/).waitFor();
  await inView(name(page), "The empty beach's name");
  await inView(panel(page).getByRole("status"), "The empty beach's message");
});

// HERO-17 review (main 3d6d330): a keyboard close gave focus back to the pin with the page still scrolled down to
// the preview, so the focused pin sat above the screen on small phones. Once the preview has closed and the layout
// has settled, the pin must be on screen, visibly focused, not covered, and the preview must stay closed.
test("HERO-17: a keyboard close leaves the beach pin focused and on screen; a tap close does not scroll", { timeout: 150_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  await fixtures.publish("dominical", "Synthetic keyboard close clip", 30);
  const failures: string[] = [];
  const pinState = (page: Page) => pin(page, "dominical").evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      focused: document.activeElement === element, visible: element.matches(":focus-visible"),
      onScreen: box.top >= -1 && box.bottom <= innerHeight + 1 && box.left >= -1 && box.right <= innerWidth + 1,
      hit: Boolean(hit && (hit === element || element.contains(hit))), pressed: element.getAttribute("aria-pressed"),
      top: Math.round(box.top), bottom: Math.round(box.bottom), height: innerHeight, scrollY: Math.round(scrollY),
    };
  });
  for (const locale of ["en", "es-CR"] as const) {
    for (const viewport of [{ width: 320, height: 568 }, PHONE]) {
      for (const close of ["Escape from Open clip", "Enter on Close"] as const) {
        const where = `${locale} ${viewport.width}x${viewport.height} ${close}`;
        const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
        await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
        const page = await context.newPage();
        await fakeGoogle(page);
        page.setDefaultTimeout(8_000);
        try {
          await page.goto(app, { waitUntil: "networkidle" });
          await pinsStill(page);
          for (let presses = 0; presses < 25 && !await active(pin(page, "dominical")); presses++) await page.keyboard.press("Tab");
          assert.ok(await active(pin(page, "dominical")), "Tab reaches the Dominical pin");
          await page.keyboard.press("Enter");
          await video(page).waitFor();
          const target = close === "Escape from Open clip"
            ? panel(page).getByRole("link", { name: locale === "en" ? "Open clip" : "Abrir video" })
            : panel(page).locator("button.landing-preview-dismiss");
          for (let presses = 0; presses < 15 && !await active(target); presses++) await page.keyboard.press("Tab");
          assert.ok(await active(target), `Tab reaches ${close}`);
          await page.keyboard.press(close === "Escape from Open clip" ? "Escape" : "Enter");
          await video(page).waitFor({ state: "detached" });
          await delay(400);
          const settled = await pinState(page);
          await delay(800);
          const later = await pinState(page);
          for (const [when, state] of [["after 400 ms", settled], ["after 1.2 s", later]] as const) {
            if (!state.focused || !state.visible || !state.onScreen || !state.hit || state.pressed !== "false") failures.push(`${where} ${when}: ${JSON.stringify(state)}`);
          }
          if (await video(page).count() !== 0) failures.push(`${where}: the preview opened again`);
        } catch (error) {
          failures.push(`${where}: ${(error as Error).message.split("\n")[0]}`);
        }
        if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/hero17-close-${where.replace(/\W+/g, "-")}.png` });
        await context.close();
      }
    }
  }

  // Ordinary pointer navigation: a tap on Close closes the preview where the visitor is, without a scroll jump,
  // and focus coming back to the pin does not open the preview again.
  for (const viewport of [{ width: 320, height: 568 }, PHONE]) {
    const where = `tap ${viewport.width}x${viewport.height}`;
    const page = await newMobilePage(browser, viewport);
    await fakeGoogle(page);
    page.setDefaultTimeout(8_000);
    try {
      await page.goto(app, { waitUntil: "networkidle" });
      await pinsStill(page);
      await pin(page, "dominical").tap();
      await video(page).waitFor();
      await settledBoxes(page);
      const before = await page.evaluate(() => Math.round(scrollY));
      await panel(page).locator("button.landing-preview-dismiss").tap();
      await video(page).waitFor({ state: "detached" });
      await delay(600);
      const state = await pinState(page);
      if (Math.abs(state.scrollY - before) > 1) failures.push(`${where}: the page scrolled from ${before} to ${state.scrollY}`);
      if (state.pressed !== "false" || await video(page).count() !== 0) failures.push(`${where}: the preview opened again ${JSON.stringify(state)}`);
    } catch (error) {
      failures.push(`${where}: ${(error as Error).message.split("\n")[0]}`);
    }
    await page.close();
  }
  assert.deepEqual(failures, []);
});
