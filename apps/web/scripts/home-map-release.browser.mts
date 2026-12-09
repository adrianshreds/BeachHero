// Location consent, keyboard access and attribution checks for the homepage discovery map.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { translations } from "../src/lib/i18n/messages.ts";
import { LANDING_BEACH_IDS } from "../src/lib/landing-beach.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";

/** The featured beaches, in the order Home lists them. */
const FEATURED: readonly string[] = LANDING_BEACH_IDS;
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { mapsState } from "./lib/fake-google-maps.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { assertVisibleFocus, discovery, listBeach, mapFrame, openDiscovery, PHONE, preview, reachChosenHeading, stubLocation } from "./lib/home-map-page.mts";

// The List names every beach once: the five pilot beaches, then the 54 catalogue spots (all of them take clips).
const ALL = 5 + SURF_SPOTS.length;
let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const NEAR = { latitude: 9.251234567, longitude: -83.864321987, accuracy: 25 };
const locationCalls = (page: Page) => page.evaluate(() => (window as unknown as { mapLocationTest: { calls: number } }).mapLocationTest.calls);
const resolveLocation = (page: Page, reading = NEAR) => page.evaluate((coords) => {
  const test = (window as unknown as { mapLocationTest: { resolve: PositionCallback } }).mapLocationTest;
  test.resolve({ coords, timestamp: Date.now() } as GeolocationPosition);
}, reading);

test("map discovery: location requires permission, never loads footage, and waits to move the map in List", { timeout: 75_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const copy = locale === "en" ? {
      locate: "Use my location", allow: "Allow location check", list: "List", map: "Map",
      near: "Showing 3 beaches near you.", all: "Show all beaches",
      notice: /exact location is never sent or saved.*Google Maps receives the public beach area/,
    } : {
      locate: "Usar mi ubicación", allow: "Permitir la verificación de ubicación", list: "Lista", map: "Mapa",
      near: "Se muestran 3 playas cerca de usted.", all: "Ver todas las playas",
      notice: /ubicación exacta nunca se envía ni se guarda.*Google Maps recibe la zona de playas públicas/,
    };
    const { page, context, app, clips } = await openDiscovery(browser, PHONE, locale);
    await stubLocation(page);
    const outgoing: string[] = [];
    page.on("request", (request) => outgoing.push(request.url() + (request.postData() ?? "")));
    await page.goto(app);
    await page.waitForFunction(() => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= 6);
    assert.equal(await locationCalls(page), 0);
    const scope = discovery(page);
    await scope.getByRole("button", { name: copy.list, exact: true }).click();
    const before = (await mapsState(page)).cameras.length;
    await scope.getByRole("button", { name: copy.locate }).click();
    await scope.getByText(copy.notice).waitFor();
    assert.equal(await locationCalls(page), 0);
    await scope.getByRole("button", { name: copy.allow }).press("Enter");
    assert.equal(await locationCalls(page), 1);
    await resolveLocation(page);
    await scope.getByText(copy.near, { exact: true }).waitFor();
    // Within 50 km, nearest first: Playa Hermosa - Osa Peninsula lies between Dominical and Playa Chaman.
    assert.deepEqual(await scope.locator("nav button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach"))),
      ["dominical", "playa-hermosa-osa-peninsula-r14207463", "uvita"]);
    assert.equal((await mapsState(page)).cameras.length, before);
    assert.deepEqual(clips, []);
    await scope.getByRole("button", { name: copy.map, exact: true }).click();
    await page.waitForFunction((count) => (window as unknown as { __maps: { cameras: unknown[] } }).__maps.cameras.length > count, before);
    const center = (await mapsState(page)).cameras.at(-1)!.center;
    assert.ok(center.lat > 8.9 && center.lat < 9.6 && center.lng < -83.5 && center.lng > -84.5);
    assert.ok(!outgoing.some((request) => request.includes(String(NEAR.latitude)) || request.includes(String(NEAR.longitude))));
    await scope.getByRole("button", { name: copy.all }).click();
    assert.equal(await scope.locator("nav button").count(), ALL);
    assert.deepEqual(clips, []);
    await context.close();
  }
});

test("map discovery: a pending location answer cannot undo a deliberate beach selection", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const { page, app, clips } = await openDiscovery(browser);
  await stubLocation(page);
  await page.goto(app);
  const scope = discovery(page);
  await scope.getByRole("button", { name: "Use my location" }).click();
  await scope.getByRole("button", { name: "Allow location check" }).click();
  await listBeach(page, "tamarindo").click();
  await resolveLocation(page);
  await assertVisibleFocus(preview(page).getByRole("heading", { name: "Tamarindo" }));
  assert.equal(await scope.getByText(/near you|Locating/).count(), 0);
  assert.equal(await scope.locator("nav button").count(), ALL);
  assert.deepEqual(clips, []);
});

test("map discovery: a rough location returns to the coast and keeps every beach selectable", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, PHONE, locale);
    try {
      await stubLocation(page);
      await page.goto(app);
      const map = mapFrame(page);
      const scope = discovery(page);
      await map.locator("button[data-beach], button[data-cluster]").first().waitFor();
      await listBeach(page, "tamarindo").click();
      await page.waitForFunction(() => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= 9);
      assert.equal(await locationCalls(page), 0);
      await scope.getByRole("button", { name: tr("landingUseLocation") }).click();
      await scope.getByRole("button", { name: tr("landingLocQAllowName") }).click();
      assert.equal(await locationCalls(page), 1);
      assert.equal(await page.evaluate(() =>
        (window as unknown as { mapLocationTest: { options: PositionOptions } }).mapLocationTest.options.enableHighAccuracy), true);
      await resolveLocation(page, { ...NEAR, accuracy: 30_000 });
      await scope.getByRole("status").filter({ hasText: tr("landingLocationImprecise") }).waitFor();
      await page.waitForFunction(() => {
        const zoom = Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom"));
        return zoom >= 6 && zoom <= 8;
      });
      assert.equal(await scope.locator("nav button").count(), ALL);
      await listBeach(page, "pavones").click();
      await preview(page).getByRole("heading", { name: "Pavones" }).waitFor();
      assert.deepEqual(clips, []);
    } finally { await context.close(); }
  }
});

test("map discovery: Escape and leaving the page cancel a pending location answer", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, PHONE, locale);
    try {
      await stubLocation(page);
      await page.goto(app);
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      const scope = discovery(page);
      const locate = scope.getByRole("button", { name: tr("landingUseLocation") });
      const cancel = scope.getByRole("button", { name: tr("landingCancelLocation") });
      for (const event of ["Escape", "visibilitychange", "pagehide"] as const) {
        await locate.click();
        await scope.getByRole("button", { name: tr("landingLocQAllowName") }).click();
        await cancel.waitFor();
        const before = (await mapsState(page)).cameras.length;
        if (event === "Escape") await page.keyboard.press(event);
        else await page.evaluate((event) => {
          if (event === "pagehide") window.dispatchEvent(new PageTransitionEvent(event, { persisted: true }));
          else {
            Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
            document.dispatchEvent(new Event(event));
            Reflect.deleteProperty(document, "visibilityState");
            document.dispatchEvent(new Event(event));
          }
        }, event);
        await resolveLocation(page);
        await cancel.waitFor({ state: "hidden" });
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        assert.equal(await scope.locator("nav button").count(), ALL, `${locale} ${event} keeps all beaches`);
        assert.equal((await mapsState(page)).cameras.length, before, `${locale} ${event} ignores the late camera update`);
      }
      assert.equal(await locationCalls(page), 3);
      assert.deepEqual(clips, []);
    } finally { await context.close(); }
  }
});

test("map discovery: Escape restores focus to a replacement pin or the spot's List row", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, PHONE, locale);
    try {
      await page.goto(app);
      const scope = discovery(page);
      assert.equal(await scope.locator("details").count(), 0, "no separate catalogue list");
      const id = SURF_SPOTS[0].id;
      const row = listBeach(page, id);
      await row.press("Enter");
      await page.waitForFunction(() => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= 12);
      const close = preview(page).getByRole("button", { name: tr("landingDismissPreview") });
      await close.press("Enter");
      await assertVisibleFocus(row);
      const pin = mapFrame(page).locator(`button[data-beach="${id}"]`);
      await pin.press("Enter");
      await close.press("Escape");
      await assertVisibleFocus(pin);
      await pin.press("Enter");
      await scope.getByRole("button", { name: tr("landingBeachList"), exact: true }).press("Enter");
      await close.press("Escape");
      await assertVisibleFocus(row);
      assert.deepEqual(clips, []);
    } finally { await context.close(); }
  }
});

test("map discovery: losing a focused map marker reveals the fallback focus", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const { page, app, clips } = await openDiscovery(browser, PHONE);
  await page.goto(app);
  const map = mapFrame(page);
  await map.locator("button[data-beach], button[data-cluster]").last().focus();
  await page.evaluate(() => {
    const box = document.querySelector("[data-surf-map]")!.getBoundingClientRect();
    window.scrollBy(0, box.top + 170);
  });
  await page.evaluate(() => (window as unknown as { gm_authFailure(): void }).gm_authFailure());
  await map.waitFor({ state: "detached" });
  await assertVisibleFocus(discovery(page).getByRole("heading", { name: "Choose your beach" }));
  assert.deepEqual(clips, []);
});

test("map discovery: short phone at 200% text can open and close every one of the 59 beaches", { timeout: 150_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const viewport = { width: 320, height: 568 };
  const es = translations("es-CR");
  const { page, app, clips } = await openDiscovery(browser, viewport, "es-CR");
  await page.goto(app);
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await discovery(page).getByRole("button", { name: "Lista", exact: true }).click();
  assert.equal(await mapFrame(page).isVisible(), false);
  const ids = await discovery(page).locator("nav button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach")));
  assert.deepEqual(ids, [...LANDING_BEACH_IDS, ...SURF_SPOTS.map(({ id }) => id).filter((id) => !FEATURED.includes(id))]);
  const names = Object.fromEntries([...SURF_SPOTS.map(({ id, name }) => [id, name]), ["tamarindo", "Tamarindo"], ["santa-teresa", "Santa Teresa"],
    ["dominical", "Dominical"], ["uvita", "Playa Chaman"], ["pavones", "Pavones"]]);
  for (const id of ids as string[]) {
    const row = listBeach(page, id);
    await row.press("Enter");
    await reachChosenHeading(page, preview(page).getByRole("heading", { name: names[id], exact: true }));
    // No clips in this fixture: every beach, spot or not, shows the true empty state and its footage search.
    await preview(page).getByText(es("landingWeeklyEmpty"), { exact: true }).waitFor();
    assert.equal(await preview(page).getByText(es("spotNoClips"), { exact: true }).count(), 0, id);
    assert.equal(await preview(page).getByRole("link", { name: es("landingFindBeachFootage"), exact: true }).getAttribute("href"), `/gallery?edit=1&beach=${id}`);
    await preview(page).getByRole("button", { name: "Cerrar la vista previa de la playa", exact: true }).press("Enter");
    await assertVisibleFocus(row);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width);
  assert.deepEqual(clips, []);
});

test("map discovery: the public catalogue download sits beside its licence and matches the bundled data", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const { page, app } = await openDiscovery(browser);
  await page.goto(app);
  const scope = discovery(page);
  const source = scope.getByRole("link", { name: "Download the surf spot data (JSON)", exact: true });
  const url = await source.getAttribute("href");
  assert.equal(url, "/data/surf-spots/cr-pacific.json");
  assert.equal(await source.getAttribute("download"), "cr-pacific.json");
  assert.equal(await scope.getByRole("link", { name: "Open Database License", exact: true }).getAttribute("href"),
    "https://opendatacommons.org/licenses/odbl/1-0/");
  const response = await page.request.get(new URL(url, app).href);
  assert.ok(response.ok());
  const expected = await readFile(new URL("../src/data/surf-spots/cr-pacific.json", import.meta.url));
  assert.deepEqual(await response.body(), expected);
});

// Every map button names its beach or spot ids once (data-beach for one, data-cluster for a group).
const markerIds = (page: Page) => mapFrame(page).locator("button[data-beach], button[data-cluster]").evaluateAll((buttons) =>
  buttons.flatMap((button) => (button.getAttribute("data-cluster") ?? button.getAttribute("data-beach") ?? "").split(" ")));

test("map discovery: each catalogue spot is one marker, opens by touch, and reads in both languages", { timeout: 240_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const known = new Set<string>([...SURF_SPOTS.map(({ id }) => id), ...LANDING_BEACH_IDS]);
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, PHONE, locale);
    try {
      await page.goto(app);
      await page.waitForFunction(() => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= 6);
      const overview = await markerIds(page);
      assert.equal(new Set(overview).size, overview.length, `${locale}: no id in two markers`);
      assert.ok(overview.every((id) => known.has(id)), `${locale}: markers are only clip beaches and catalogue spots`);
      assert.ok(overview.some((id) => !FEATURED.includes(id)), `${locale}: spots drawn at coast zoom`);
      // Playa Hermosa - Osa Peninsula is a featured beach now, listed once with them.
      assert.equal(await discovery(page).locator("nav button[data-spot]").count(), SURF_SPOTS.length - 1);
      assert.equal(await discovery(page).locator("details").count(), 0, `${locale}: one list, no separate catalogue`);
      const source = new RegExp(`^${tr("spotSource").split("{source}")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
      for (const item of SURF_SPOTS) {
        await listBeach(page, item.id).tap();
        const pin = mapFrame(page).locator(`button[data-beach="${item.id}"]`);
        await pin.waitFor();
        assert.equal(await pin.count(), 1, `${locale} ${item.id}: one marker`);
        // Every spot is a BeachHero beach: its marker says its weekly clip state like the five do.
        assert.equal(await pin.getAttribute("aria-label"), tr("landingBeachPin", { beach: item.name, state: tr("landingPinEmpty") }));
        const ids = await markerIds(page);
        assert.equal(ids.filter((id) => id === item.id).length, 1, `${locale} ${item.id}: in no other marker`);
        await preview(page).getByRole("heading", { name: item.name, exact: true }).waitFor();
        // Punta Burica is in Panama, and says so; every other spot is in Costa Rica.
        const place = item.country === "PA" ? tr("spotInPanama", { area: item.area, province: item.province }) : `${item.area}, ${item.province}`;
        await preview(page).getByText(place, { exact: true }).waitFor();
        assert.deepEqual(await listBeach(page, item.id).locator("span").allTextContents(), [place, tr("landingPinEmpty")], `${locale} ${item.id}: list place and state`);
        await preview(page).getByText(tr("landingWeeklyEmpty"), { exact: true }).waitFor();
        assert.equal(await preview(page).getByRole("link", { name: tr("landingFindBeachFootage"), exact: true }).getAttribute("href"),
          `/gallery?edit=1&beach=${item.id}`, `${locale} ${item.id}: footage search`);
        assert.equal(await preview(page).getByRole("button", { name: tr("landingPlayNearbyClip") }).count(), 0, `${locale} ${item.id}: no Play without a clip`);
        await preview(page).getByText(source).waitFor();
        // How close the marker is to the break: at the feature, on the beach as a whole, or approximate.
        const precision = ({ feature: "spotPrecisionFeature", beach: "spotPrecisionBeach", approximate: "spotPrecisionApproximate" } as const)[item.precision];
        await preview(page).getByText(tr(precision), { exact: true }).waitFor();
        // QA of 539eed9: the chosen spot's label fits its name and covers no other marker, so a tap on a
        // neighbouring dot opens that neighbour.
        const hits = await mapFrame(page).evaluate((frame, chosen) => {
          const label = frame.querySelector<HTMLElement>(`button[data-beach="${chosen}"]`)!;
          // The name's own text box, inside the label's border (the connector to a shifted dot is drawn outside it).
          const text = document.createRange();
          text.selectNodeContents(label);
          const inner = label.getBoundingClientRect(), name = text.getBoundingClientRect();
          const left = inner.left + label.clientLeft, top = inner.top + label.clientTop;
          const fits = name.left >= left - 0.5 && name.top >= top - 0.5
            && name.right <= left + label.clientWidth + 0.5 && name.bottom <= top + label.clientHeight + 0.5;
          const size = `text ${name.width.toFixed(1)}x${name.height.toFixed(1)} in ${label.clientWidth}x${label.clientHeight}`;
          const covered = [...frame.querySelectorAll<HTMLElement>("button[data-beach] > span")].flatMap((dot) => {
            const box = dot.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.top + box.height / 2;
            if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return [];
            const owner = dot.parentElement!.getAttribute("data-beach");
            const hit = document.elementFromPoint(x, y)?.closest("button")?.getAttribute("data-beach");
            return hit === owner ? [] : [`${owner} under ${hit}`];
          });
          return { fits, size, covered };
        }, item.id);
        assert.ok(hits.fits, `${locale} ${item.id}: the name fits its label (${hits.size})`);
        assert.deepEqual(hits.covered, [], `${locale} ${item.id}: no marker under another`);
        // A spot placed from a GeoNames point credits it (CC BY 4.0); the others name only OpenStreetMap.
        const geonames = preview(page).getByRole("link", { name: "GeoNames", exact: true });
        if (item.geonames) assert.equal(await geonames.getAttribute("href"), item.geonames, `${locale} ${item.id}: GeoNames credit`);
        else assert.equal(await geonames.count(), 0, `${locale} ${item.id}: no GeoNames credit`);
        await preview(page).getByRole("button", { name: tr("landingDismissPreview") }).tap();
        await preview(page).waitFor({ state: "hidden" });
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), PHONE.width);
      assert.deepEqual(clips, []);
    } finally { await context.close(); }
  }
});
