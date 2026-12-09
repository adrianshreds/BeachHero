// The home page's beach search, and a List row that shows its beach zoomed in on the map. Chromium emulation
// with the deterministic stand-in for Google Maps (fake-google-maps.mts), not a physical phone.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Locator, Page } from "playwright";
import { translations } from "../src/lib/i18n/messages.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { MAPS_URL, mapsState } from "./lib/fake-google-maps.mts";
import { assertVisibleFocus, DESKTOP, discovery, listBeach, mapFrame, openDiscovery, PHONE, preview, stubLocation, type Locale } from "./lib/home-map-page.mts";

const FEATURED = ["tamarindo", "santa-teresa", "dominical", "playa-hermosa-osa-peninsula-r14207463", "uvita", "pavones"];
// Playa Hermosa - Osa Peninsula is featured, so it is listed once, with the featured beaches.
const ALL_IDS = [...FEATURED, ...SURF_SPOTS.map(({ id }) => id).filter((id) => !FEATURED.includes(id))];
const HERMOSA = ["playa-hermosa-osa-peninsula-r14207463", "playa-hermosa-n390096365", "playa-hermosa-w25925238"];
// Within 50 km of the location fix near Dominical, nearest first.
const NEARBY = ["dominical", "playa-hermosa-osa-peninsula-r14207463", "uvita"];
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

// Waits until the page has stopped scrolling (smooth scrolling included).
const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  let last = -1;
  let still = 0;
  let frames = 0;
  const tick = () => {
    still = scrollY === last ? still + 1 : 0;
    last = scrollY;
    if (still >= 8 || ++frames > 400) done(); else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));

type Box = { top: number; bottom: number; left: number; right: number };
// Measured independently of the component: the room between the real sticky header (wide screens) and the real
// phone bar; the chosen beach's actual map button (its own, or its group's) and the preview heading row; what
// has focus, and the focused button's outline.
async function handoff(page: Page, id: string) {
  return page.evaluate((id) => {
    const pinned = (node: HTMLElement | null): node is HTMLElement => Boolean(node && node.getClientRects().length
      && ["sticky", "fixed"].includes(getComputedStyle(node).position));
    const header = document.querySelector<HTMLElement>(".site-top");
    const bar = document.querySelector<HTMLElement>(".site-nav-phone");
    const band = { top: pinned(header) ? Math.max(0, header.getBoundingClientRect().bottom) : 0,
      bottom: pinned(bar) ? Math.min(innerHeight, bar.getBoundingClientRect().top) : innerHeight };
    const frame = document.querySelector<HTMLElement>("[data-surf-map]")!;
    const pin = [...frame.querySelectorAll<HTMLElement>("button[data-beach], button[data-cluster]")]
      .find((button) => button.dataset.beach === id || button.dataset.cluster?.split(" ").includes(id))!;
    const heading = document.getElementById("landing-preview-title")!;
    const box = (node: Element) => { const { top, bottom, left, right } = node.getBoundingClientRect(); return { top, bottom, left, right }; };
    const style = getComputedStyle(pin);
    return { band, width: innerWidth, pin: box(pin), heading: box(heading.parentElement!), pinPressed: pin.getAttribute("aria-pressed"),
      focused: document.activeElement === heading ? "heading" : document.activeElement === pin ? "pin" : String(document.activeElement?.outerHTML.slice(0, 90)),
      pinOutline: `${style.outlineStyle} ${style.outlineWidth}` };
  }, id);
}
const within = (box: Box, band: { top: number; bottom: number }, width: number) =>
  box.top >= band.top - 0.5 && box.bottom <= band.bottom + 0.5 && box.left >= -0.5 && box.right <= width + 0.5;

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
  // The marker's real button and the focused heading are both between the header and the phone bar.
  await settle(page);
  const shown = await handoff(page, id);
  assert.ok(shown.focused === "heading" && within(shown.pin, shown.band, shown.width) && within(shown.heading, shown.band, shown.width),
    `${id}: marker button and heading in the safe area (${JSON.stringify(shown)})`);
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
  await discovery(page).getByText("Se muestran 3 playas cerca de usted.", { exact: true }).waitFor();
  assert.deepEqual(await rowIds(page), NEARBY);
  await searchBox(page, "es-CR").fill("hermosa");
  assert.deepEqual(await rowIds(page), HERMOSA, "search is not limited to the nearby beaches");
  await searchBox(page, "es-CR").fill("pavo");
  assert.deepEqual(await rowIds(page), ["pavones"], "a featured beach outside the match");
  await searchBox(page, "es-CR").fill(" ");
  assert.deepEqual(await rowIds(page), NEARBY, "a blank query keeps the nearby list");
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

// HOLD on fce1278 (review and QA): on short screens the selected pin ended up below the viewport. Each case:
// the chosen beach's real map button ends inside the safe area. Where it fits with the preview heading, the
// heading keeps focus there too; where it cannot (short, stacked screens), the button itself is focused with a
// visible ring, and pressing it (the same input) brings the focused preview heading into the safe area.
const SHORT_SCREENS = [
  { size: { width: 844, height: 390 }, locale: "en", input: "click", fits: true },
  { size: { width: 844, height: 390 }, locale: "es-CR", input: "keyboard", fits: true, motion: "no-preference" },
  { size: { width: 1280, height: 500 }, locale: "en", input: "keyboard", fits: true, motion: "no-preference" },
  { size: { width: 1280, height: 500 }, locale: "es-CR", input: "click", fits: true },
  { size: { width: 667, height: 375 }, locale: "es-CR", input: "tap", fits: false },
  { size: { width: 667, height: 375 }, locale: "en", input: "keyboard", fits: false, motion: "no-preference" },
  { size: { width: 568, height: 320 }, locale: "en", input: "tap", fits: false },
  { size: { width: 568, height: 320 }, locale: "es-CR", input: "keyboard", fits: false },
  { size: PHONE, locale: "en", input: "tap", large: true },
  { size: PHONE, locale: "es-CR", input: "keyboard", large: true, motion: "no-preference" },
] as const;

async function press(target: Locator, input: "click" | "tap" | "keyboard") {
  if (input === "click") await target.click();
  else if (input === "tap") await target.tap();
  else { await target.focus(); await target.press("Enter"); }
}

test("beach search: on short screens a chosen row's pin is in view, with its preview or as the focused route to it", { timeout: 240_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const screen of SHORT_SCREENS) {
    const { size, locale, input } = screen;
    const what = `${size.width}x${size.height}${"large" in screen ? " 200% text" : ""} ${locale} ${input}${"motion" in screen ? " normal motion" : ""}`;
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, size, locale, false, "motion" in screen ? screen.motion : "reduce");
    try {
      await page.goto(app);
      if ("large" in screen) await page.addStyleTag({ content: "html { font-size: 200% }" });
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      await viewButton(page, locale, "landingBeachList").click();
      for (const [query, id, name, position, zoom] of [["pavones", "pavones", "Pavones", PAVONES, 9], ["hermosa osa", OSA.id, OSA.name, OSA.position, 13]] as const) {
        await searchBox(page, locale).fill(query);
        await press(listBeach(page, id), input);
        await page.waitForFunction(({ lat, lng }) => {
          const last = (window as unknown as { __maps: { cameras: { center: { lat: number; lng: number } }[] } }).__maps.cameras.at(-1);
          return last && Math.abs(last.center.lat - lat) < 1e-6 && Math.abs(last.center.lng - lng) < 1e-6;
        }, position);
        assert.ok((await mapsState(page)).cameras.at(-1)!.zoom >= zoom, `${what} ${id}: zoom`);
        await page.waitForFunction(() => document.activeElement?.closest("[data-surf-map]") || document.activeElement?.id === "landing-preview-title");
        await settle(page);
        const shown = await handoff(page, id);
        const why = `${what} ${id}: ${JSON.stringify(shown)}`;
        const round = ({ top, bottom }: { top: number; bottom: number }) => `${Math.round(top)}–${Math.round(bottom)}`;
        t.diagnostic(`${what} ${id}: focus ${shown.focused}; safe y ${round(shown.band)}, pin button y ${round(shown.pin)}, heading y ${round(shown.heading)}`);
        assert.equal(shown.pinPressed, "true", why);
        assert.ok(within(shown.pin, shown.band, shown.width), `the selected map button is in the safe area: ${why}`);
        if ("fits" in screen) assert.equal(shown.focused, screen.fits ? "heading" : "pin", why);
        if (shown.focused === "heading") {
          assert.ok(within(shown.heading, shown.band, shown.width), `the focused heading is in the safe area too: ${why}`);
        } else {
          assert.equal(shown.focused, "pin", why);
          assert.equal(shown.pinOutline, "solid 3px", `a visible focus ring: ${why}`);
          // Only when the two really cannot share the room: at closest the page keeps 4 px clear of the header and
          // the bar and room for the button's 3 px focus ring.
          const span = Math.max(shown.pin.bottom, shown.heading.bottom) - Math.min(shown.pin.top, shown.heading.top);
          assert.ok(span > shown.band.bottom - shown.band.top - 24, `pin and heading cannot fit together: ${why}`);
          await press(mapFrame(page).locator(`button[data-beach="${id}"]`), input);
          await assertVisibleFocus(preview(page).getByRole("heading", { name, exact: true }));
          await settle(page);
          const opened = await handoff(page, id);
          assert.ok(opened.focused === "heading" && within(opened.heading, opened.band, opened.width), `the pin opens its preview heading: ${JSON.stringify(opened)}`);
          // The pin was only the way back: closing still returns to the row that chose the beach.
          await press(preview(page).getByRole("button", { name: tr("landingDismissPreview"), exact: true }), input);
          await assertVisibleFocus(listBeach(page, id));
          await press(listBeach(page, id), input);
          await settle(page);
          assert.equal((await handoff(page, id)).focused, "pin", `${why}: chosen again`);
        }
        assert.equal(await preview(page).getByRole("link", { name: tr("landingFindBeachFootage"), exact: true }).getAttribute("href"), `/gallery?edit=1&beach=${id}`);
        assert.equal(await preview(page).locator("video").count(), 0);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), size.width, what);
      assert.deepEqual(clips, [], what);
    } finally { await context.close(); }
  }
});

test("beach search: a fast switch back to the List stops the pending scroll, and a failed map hands focus to the preview", { timeout: 90_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const [size, locale, motion] of [[{ width: 844, height: 390 }, "en", "no-preference"], [{ width: 667, height: 375 }, "es-CR", "reduce"]] as const) {
    const { page, context, app, clips } = await openDiscovery(browser, size, locale, false, motion);
    try {
      await page.goto(app);
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      await viewButton(page, locale, "landingBeachList").click();
      await searchBox(page, locale).fill("hermosa osa");
      // Chosen, then straight back to the List before the camera's scroll: nothing scrolls the page afterwards.
      await listBeach(page, OSA.id).click();
      await viewButton(page, locale, "landingBeachList").click();
      await settle(page);
      const before = await page.evaluate(() => scrollY);
      await page.waitForTimeout(1_800);
      assert.equal(await page.evaluate(() => scrollY), before, `${locale}: no late scroll`);
      assert.equal(await mapFrame(page).isVisible(), false);
      assert.equal(await preview(page).getByRole("heading", { name: OSA.name, exact: true }).isVisible(), true, "the preview stays");

      // The map fails while the chosen pin has focus (or the heading does): the preview heading ends with focus.
      await listBeach(page, OSA.id).click();
      await page.waitForFunction(() => document.activeElement?.closest("[data-surf-map]") || document.activeElement?.id === "landing-preview-title");
      await settle(page);
      const focus = (await handoff(page, OSA.id)).focused;
      assert.equal(focus, size.width < 700 ? "pin" : "heading", locale);
      await page.evaluate(() => (window as unknown as { gm_authFailure(): void }).gm_authFailure());
      await mapFrame(page).waitFor({ state: "detached" });
      await assertVisibleFocus(preview(page).getByRole("heading", { name: OSA.name, exact: true }));
      await searchBox(page, locale).fill("pav");
      assert.deepEqual(await rowIds(page), ["pavones"]);
      assert.deepEqual(clips, []);
    } finally { await context.close(); }
  }
});

// Maps is still loading when a row is chosen, and arrives (or fails) only after the reveal's 1.5 s wait. With no
// further input the first real draw still brings the chosen pin into view; after a person's own wheel or key the
// page and focus stay where they put them; a failure leaves the preview heading focused.
const LATE_MAP = [
  { size: { width: 667, height: 375 }, locale: "en", then: "draw" },
  { size: { width: 667, height: 375 }, locale: "en", then: "wheel" },
  { size: PHONE, locale: "es-CR", large: true, then: "draw" },
  { size: PHONE, locale: "es-CR", large: true, then: "key" },
  { size: PHONE, locale: "es-CR", large: true, then: "fail" },
] as const;

test("beach search: a map ready after the wait still shows the chosen pin, unless the person moved on or it failed", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const screen of LATE_MAP) {
    const { size, locale, then } = screen;
    const what = `${size.width}x${size.height}${"large" in screen ? " 200% text" : ""} ${locale} ${then}`;
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, size, locale);
    let release!: (load: boolean) => void;
    const held = new Promise<boolean>((done) => { release = done; });
    try {
      await page.route(MAPS_URL, async (route) => { if (await held) await route.fallback(); else await route.abort(); });
      await page.goto(app, { waitUntil: "domcontentloaded" });
      if ("large" in screen) await page.addStyleTag({ content: "html { font-size: 200% }" });
      await viewButton(page, locale, "landingBeachList").click();
      await searchBox(page, locale).fill("hermosa osa");
      await press(listBeach(page, OSA.id), "keyboard");
      assert.equal(await mapFrame(page).getAttribute("aria-busy"), "true", `${what}: Maps still loading`);
      await page.waitForTimeout(1_700);
      const heading = preview(page).getByRole("heading", { name: OSA.name, exact: true });
      // The wait shows the focused heading meanwhile.
      await assertVisibleFocus(heading);
      if (then === "wheel") {
        const y = await page.evaluate(() => scrollY);
        await page.mouse.move(size.width / 2, size.height / 2);
        await page.mouse.wheel(0, -150);
        await settle(page);
        assert.notEqual(await page.evaluate(() => scrollY), y, `${what}: the wheel moved the page`);
      }
      if (then === "key") await page.keyboard.press("Tab");
      await settle(page);
      const left = () => page.evaluate(() => ({ y: scrollY, focus: document.activeElement?.outerHTML.slice(0, 120) }));
      const before = await left();
      release(then !== "fail");
      if (then === "fail") {
        await discovery(page).getByRole("status").filter({ hasText: tr("mapUnavailable") }).waitFor();
        assert.equal(await mapFrame(page).count(), 0, what);
        await assertVisibleFocus(heading);
        await searchBox(page, locale).fill("pav");
        assert.deepEqual(await rowIds(page), ["pavones"], what);
      } else {
        await page.waitForFunction(({ lat, lng }) => {
          const last = (window as unknown as { __maps?: { cameras: { center: { lat: number; lng: number } }[] } }).__maps?.cameras.at(-1);
          return last && Math.abs(last.center.lat - lat) < 1e-6 && Math.abs(last.center.lng - lng) < 1e-6;
        }, OSA.position);
        await mapFrame(page).locator(`button[data-beach="${OSA.id}"][aria-pressed="true"]`).waitFor();
        await page.waitForTimeout(300);
        await settle(page);
        const shown = await handoff(page, OSA.id);
        t.diagnostic(`${what}: focus ${shown.focused}; safe y ${Math.round(shown.band.top)}–${Math.round(shown.band.bottom)}, pin button y ${Math.round(shown.pin.top)}–${Math.round(shown.pin.bottom)}, heading y ${Math.round(shown.heading.top)}–${Math.round(shown.heading.bottom)}`);
        if (then === "draw") {
          assert.ok(within(shown.pin, shown.band, shown.width), `the first real draw shows the chosen button: ${what} ${JSON.stringify(shown)}`);
          if (shown.focused === "heading") assert.ok(within(shown.heading, shown.band, shown.width), `${what} ${JSON.stringify(shown)}`);
          else {
            assert.equal(shown.focused, "pin", what);
            assert.equal(shown.pinOutline, "solid 3px", what);
          }
        } else {
          assert.deepEqual(await left(), before, `${what}: nothing moves the page or focus after the person's own input`);
        }
      }
      assert.deepEqual(clips, [], what);
    } finally { release(true); await context.close(); }
  }
});

test("beach search: without the map, or when it fails, search and the preview keep working",{ timeout: 90_000 }, async (t) => {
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
      await listBeach(page, HERMOSA[2]).click();
      await assertVisibleFocus(preview(page).getByRole("heading", { name: "Playa Hermosa South", exact: true }));
      assert.deepEqual(clips, []);
    } finally { await failing.context.close(); }
  }
});
