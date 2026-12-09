// The home page's beach search, and a List row that shows its beach zoomed in on the map. Chromium emulation
// with the deterministic stand-in for Google Maps (fake-google-maps.mts), not a physical phone.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Locator, Page } from "playwright";
import { translations } from "../src/lib/i18n/messages.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { mapsState } from "./lib/fake-google-maps.mts";
import { assertVisibleFocus, DESKTOP, discovery, listBeach, mapFrame, openDiscovery, PHONE, preview, stubLocation, type Locale } from "./lib/home-map-page.mts";

const FEATURED = ["tamarindo", "santa-teresa", "dominical", "uvita", "pavones"];
const ALL_IDS = [...FEATURED, ...SURF_SPOTS.map(({ id }) => id)];
const HERMOSA = ["playa-hermosa-n390096365", "playa-hermosa-w25925238", "playa-hermosa-osa-peninsula-r14207463"];
const OSA = SURF_SPOTS.find(({ id }) => id === "playa-hermosa-osa-peninsula-r14207463")!;
const BURICA = SURF_SPOTS.at(-1)!;
const PAVONES = { lat: 8.39513, lng: -83.13609 };

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const searchBox = (page: Page, locale: Locale) => discovery(page).getByRole("searchbox", { name: translations(locale)("landingSearchBeaches"), exact: true });
const rowIds = (page: Page) => discovery(page).locator("nav#landing-beach-list button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach")));
const viewButton = (page: Page, locale: Locale, view: "landingBeachMap" | "landingBeachList") =>
  discovery(page).getByRole("button", { name: translations(locale)(view), exact: true });

async function assertInViewport(element: Locator, what: string) {
  const box = await element.boundingBox();
  const size = element.page().viewportSize()!;
  assert.ok(box && box.y >= 0 && box.y + box.height <= size.height && box.x >= 0 && box.x + box.width <= size.width,
    `${what} is on screen (${JSON.stringify(box)} in ${JSON.stringify(size)})`);
}

// The chosen beach's marker is on the map, selected, at the map's middle and on screen; the camera went to its
// exact position at least at `zoom`; the preview heading has visible focus; nothing was played.
async function assertShownOnMap(page: Page, locale: Locale, id: string, name: string, position: { lat: number; lng: number }, zoom: number, clips: string[]) {
  const tr = translations(locale);
  assert.equal(await viewButton(page, locale, "landingBeachMap").getAttribute("aria-pressed"), "true", `${id}: Map view`);
  await page.waitForFunction((least) => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= least, zoom);
  // The zoom may already be close from an earlier choice, so wait for the camera itself to arrive.
  await page.waitForFunction(({ lat, lng }) => {
    const last = (window as unknown as { __maps: { cameras: { center: { lat: number; lng: number } }[] } }).__maps.cameras.at(-1);
    return last && Math.abs(last.center.lat - lat) < 1e-6 && Math.abs(last.center.lng - lng) < 1e-6;
  }, position, { timeout: 5_000 }).catch(() => undefined);
  const camera = (await mapsState(page)).cameras.at(-1)!;
  assert.ok(Math.abs(camera.center.lat - position.lat) < 1e-6 && Math.abs(camera.center.lng - position.lng) < 1e-6, `${id}: centred (${JSON.stringify(camera)})`);
  assert.ok(camera.zoom >= zoom, `${id}: zoomed to ${camera.zoom}`);
  const pin = mapFrame(page).locator(`button[data-beach="${id}"]`);
  await pin.waitFor();
  assert.equal(await pin.getAttribute("aria-pressed"), "true", `${id}: marker selected`);
  // The marker's point (a dot marker's centre, or a named label's dot) is the middle of the map, and on screen.
  const at = await pin.evaluate((button) => {
    const holder = button.style.left ? button : button.parentElement!;
    const frame = button.closest<HTMLElement>("[data-surf-map]")!;
    const box = frame.getBoundingClientRect();
    return { x: parseFloat(holder.style.left), y: parseFloat(holder.style.top), w: frame.clientWidth, h: frame.clientHeight,
      screenY: box.top + frame.clientTop + parseFloat(holder.style.top), innerHeight };
  });
  assert.ok(Math.abs(at.x - at.w / 2) < 3 && Math.abs(at.y - at.h / 2) < 3, `${id}: marker at the map's middle (${JSON.stringify(at)})`);
  assert.ok(at.screenY > 0 && at.screenY < at.innerHeight, `${id}: marker on screen (${JSON.stringify(at)})`);
  await pin.waitFor({ state: "visible" });
  const heading = preview(page).getByRole("heading", { name, exact: true });
  await assertVisibleFocus(heading);
  assert.equal(await preview(page).getByRole("link", { name: tr("landingFindBeachFootage"), exact: true }).getAttribute("href"), `/gallery?edit=1&beach=${id}`);
  assert.equal(await preview(page).locator("video").count(), 0, `${id}: no automatic playback`);
  assert.deepEqual(clips, [], `${id}: no clip requested`);
}

test("beach search: filters all 59 in both languages, keeps the query across Map and List, and has an empty state", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const [viewport, locale] of [[DESKTOP, "en"], [PHONE, "es-CR"]] as const) {
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, viewport, locale);
    try {
      await page.goto(app);
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      const box = searchBox(page, locale);
      // A visible label and field above the list, outside its scrolling pane, in the page's type and sizes.
      await discovery(page).getByText(tr("landingSearchBeaches"), { exact: true }).waitFor();
      assert.equal(await box.getAttribute("placeholder"), tr("landingSearchHint"));
      assert.equal(await box.evaluate((input) => {
        const list = document.getElementById("landing-beach-list")!;
        return !list.parentElement!.contains(input) && Boolean(input.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING);
      }), true, `${locale}: search precedes the results pane`);
      await box.focus();
      const look = await box.evaluate((input) => {
        const style = getComputedStyle(input);
        const { width, height } = input.getBoundingClientRect();
        return { outline: style.outlineStyle, outlineWidth: style.outlineWidth, font: style.fontFamily, size: style.fontSize, width, height };
      });
      assert.deepEqual([look.outline, look.outlineWidth, look.size], ["solid", "3px", "16px"], `${locale}: visible focus and 16 px text`);
      assert.match(look.font, /^Geist/);
      assert.ok(look.height >= 44 && look.width <= viewport.width - 24, `${locale}: field size ${look.width}x${look.height}`);
      assert.deepEqual(await rowIds(page), ALL_IDS, `${locale}: empty query lists all 59 in order`);

      await box.fill("Hermosa");
      assert.deepEqual(await rowIds(page), HERMOSA, `${locale}: three Hermosa beaches`);
      await discovery(page).getByRole("status").filter({ hasText: tr("landingSearchCountOther", { count: "3" }) }).waitFor({ state: "attached" });
      await box.fill("hermosa osa");
      assert.deepEqual(await rowIds(page), [OSA.id], `${locale}: hermosa osa finds the Osa one`);
      await box.fill("HÉRMOSA  ósa");
      assert.deepEqual(await rowIds(page), [OSA.id], `${locale}: case and accents do not count`);
      await box.fill("Chamán");
      assert.deepEqual(await rowIds(page), ["uvita"], `${locale}: featured beaches by name`);
      await box.fill("nicoya");
      assert.deepEqual(await rowIds(page), ["playa-nosara-w411846810", "playa-guiones-w468979654", "samara-w54645026"], `${locale}: place text`);
      await box.fill("qqq");
      assert.deepEqual(await rowIds(page), [], `${locale}: no match`);
      await discovery(page).getByText(tr("landingSearchEmpty", { query: "qqq" }), { exact: true }).waitFor();
      await box.fill("herm");
      await viewButton(page, locale, "landingBeachList").click();
      assert.equal(await mapFrame(page).isVisible(), false);
      assert.equal(await box.inputValue(), "herm", `${locale}: List keeps the query`);
      assert.deepEqual(await rowIds(page), HERMOSA);
      await viewButton(page, locale, "landingBeachMap").click();
      assert.equal(await box.inputValue(), "herm", `${locale}: Map keeps the query`);
      assert.deepEqual(await rowIds(page), HERMOSA);
      if (viewport === DESKTOP) {
        // The results pane scrolls beside the map; the search does not move with it.
        await box.fill("");
        const before = await box.boundingBox();
        await discovery(page).locator("nav#landing-beach-list").evaluate((list) => { list.parentElement!.scrollTop = 600; });
        assert.ok(await discovery(page).locator("nav#landing-beach-list").evaluate((list) => list.parentElement!.scrollTop > 0), "the pane scrolled");
        assert.deepEqual(await box.boundingBox(), before);
      }
      await box.fill("");
      assert.deepEqual(await rowIds(page), ALL_IDS, `${locale}: clearing brings back all 59 in order`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);
      assert.deepEqual(clips, []);
    } finally { await context.close(); }
  }
});

test("beach search: reaches all 59 after a location match, and clearing it brings back the nearby list", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const { page, app, clips } = await openDiscovery(browser, PHONE, "es-CR");
  await stubLocation(page);
  await page.goto(app);
  const tr = translations("es-CR");
  await discovery(page).getByRole("button", { name: tr("landingUseLocation") }).click();
  await discovery(page).getByRole("button", { name: tr("landingLocQAllowName") }).click();
  await page.evaluate(() => (window as unknown as { mapLocationTest: { resolve: PositionCallback } }).mapLocationTest
    .resolve({ coords: { latitude: 9.251234567, longitude: -83.864321987, accuracy: 25 }, timestamp: Date.now() } as GeolocationPosition));
  await discovery(page).getByText("Se muestran Dominical y Playa Chaman, cerca de usted.", { exact: true }).waitFor();
  assert.deepEqual(await rowIds(page), ["dominical", "uvita"]);
  await searchBox(page, "es-CR").fill("hermosa");
  assert.deepEqual(await rowIds(page), HERMOSA, "search is not limited to the nearby beaches");
  await searchBox(page, "es-CR").fill("pavo");
  assert.deepEqual(await rowIds(page), ["pavones"], "a featured beach outside the match");
  await searchBox(page, "es-CR").fill(" ");
  assert.deepEqual(await rowIds(page), ["dominical", "uvita"], "a blank query keeps the nearby list");
  assert.deepEqual(clips, []);
});

test("beach search: a row shows its beach zoomed in on the map, by mouse, touch and keyboard, from List or Map", { timeout: 150_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const [viewport, locale] of [[DESKTOP, "en"], [PHONE, "es-CR"], [{ width: 360, height: 640 }, "en"]] as const) {
    const phone = viewport.width < 700;
    const { page, context, app, clips } = await openDiscovery(browser, viewport, locale);
    try {
      await page.goto(app);
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      // From List: the Osa catalogue spot, found by search, opens on the Map at the closest zoom.
      await viewButton(page, locale, "landingBeachList").click();
      await searchBox(page, locale).fill("hermosa osa");
      const osa = listBeach(page, OSA.id);
      if (phone) await osa.tap(); else await osa.click();
      await assertShownOnMap(page, locale, OSA.id, OSA.name, OSA.position, 13, clips);
      assert.equal(await osa.getAttribute("aria-pressed"), "true");
      assert.equal(await searchBox(page, locale).inputValue(), "hermosa osa", "the query stays");

      // From Map, by keyboard, after scrolling down the list: a featured beach, centred at the name zoom.
      await searchBox(page, locale).fill("pav");
      const pavones = listBeach(page, "pavones");
      await pavones.focus();
      await pavones.press("Enter");
      await assertShownOnMap(page, locale, "pavones", "Pavones", PAVONES, 9, clips);

      // The last row of the full list, far below the map on a phone: the page scrolls back up to the map.
      await searchBox(page, locale).fill("");
      const burica = listBeach(page, BURICA.id);
      await burica.scrollIntoViewIfNeeded();
      const away = (await mapFrame(page).boundingBox())!;
      if (phone) assert.ok(away.y + away.height < 0, "map scrolled away");
      await burica.press("Space");
      await assertShownOnMap(page, locale, BURICA.id, BURICA.name, BURICA.position, 13, clips);
      const frame = (await mapFrame(page).boundingBox())!;
      assert.ok(frame.y + frame.height > 0 && frame.y < viewport.height, "the map is in view");
      if (!phone) {
        // Beside the map, the preview opens at the top of its pane, so the far row is no longer the visible target.
        const pane = await discovery(page).locator("nav#landing-beach-list").evaluate((list) => list.parentElement!.getBoundingClientRect().bottom);
        assert.ok((await burica.boundingBox())!.y > pane, "the original row is scrolled out of the pane");
        await assertInViewport(mapFrame(page), "the whole map");
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);
    } finally { await context.close(); }
  }
});

test("beach search: without the map, or when it fails, search and the preview keep working", { timeout: 90_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    // Maps blocked: no Map view, the List is searchable and a row opens its preview.
    const blocked = await openDiscovery(browser, PHONE, locale, true);
    try {
      const { page, app, clips } = blocked;
      await page.goto(app);
      await discovery(page).getByRole("status").filter({ hasText: tr("mapUnavailable") }).waitFor();
      await searchBox(page, locale).fill("hermosa osa");
      await listBeach(page, OSA.id).click();
      assert.equal(await mapFrame(page).count(), 0);
      await assertVisibleFocus(preview(page).getByRole("heading", { name: OSA.name, exact: true }));
      assert.equal(await preview(page).getByRole("link", { name: tr("landingFindBeachFootage"), exact: true }).getAttribute("href"), `/gallery?edit=1&beach=${OSA.id}`);
      await searchBox(page, locale).fill("zzz");
      await discovery(page).getByText(tr("landingSearchEmpty", { query: "zzz" }), { exact: true }).waitFor();
      assert.equal(await preview(page).isVisible(), true, "the preview stays reachable");
      assert.deepEqual(clips, []);
    } finally { await blocked.context.close(); }

    // The map fails after a row was shown on it: the preview keeps focus, and the list and search remain.
    const failing = await openDiscovery(browser, DESKTOP, locale);
    try {
      const { page, app, clips } = failing;
      await page.goto(app);
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      await searchBox(page, locale).fill("pavones");
      await listBeach(page, "pavones").click();
      await assertShownOnMap(page, locale, "pavones", "Pavones", PAVONES, 9, clips);
      await page.evaluate(() => (window as unknown as { gm_authFailure(): void }).gm_authFailure());
      await mapFrame(page).waitFor({ state: "detached" });
      await assertVisibleFocus(preview(page).getByRole("heading", { name: "Pavones", exact: true }));
      await searchBox(page, locale).fill("herm");
      assert.deepEqual(await rowIds(page), HERMOSA);
      await listBeach(page, HERMOSA[1]).click();
      await assertVisibleFocus(preview(page).getByRole("heading", { name: "Playa Hermosa South", exact: true }));
      assert.deepEqual(clips, []);
    } finally { await failing.context.close(); }
  }
});
