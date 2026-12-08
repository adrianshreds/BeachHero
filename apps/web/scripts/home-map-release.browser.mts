// Location consent, keyboard access and attribution checks for the homepage discovery map.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { translations } from "../src/lib/i18n/messages.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { mapsState } from "./lib/fake-google-maps.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { assertVisibleFocus, discovery, listBeach, mapFrame, openDiscovery, PHONE, preview, stubLocation } from "./lib/home-map-page.mts";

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
      near: "Showing Playa Dominical and Playa Chamon, near you.", all: "Show all beaches",
      notice: /exact location is never sent or saved.*Google Maps receives the public beach area/,
    } : {
      locate: "Usar mi ubicación", allow: "Permitir la verificación de ubicación", list: "Lista", map: "Mapa",
      near: "Se muestran Playa Dominical y Playa Chamon, cerca de usted.", all: "Ver todas las playas",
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
    assert.equal(await scope.locator("nav button").count(), 2);
    assert.equal((await mapsState(page)).cameras.length, before);
    assert.deepEqual(clips, []);
    await scope.getByRole("button", { name: copy.map, exact: true }).click();
    await page.waitForFunction((count) => (window as unknown as { __maps: { cameras: unknown[] } }).__maps.cameras.length > count, before);
    const center = (await mapsState(page)).cameras.at(-1)!.center;
    assert.ok(center.lat > 8.9 && center.lat < 9.6 && center.lng < -83.5 && center.lng > -84.5);
    assert.ok(!outgoing.some((request) => request.includes(String(NEAR.latitude)) || request.includes(String(NEAR.longitude))));
    await scope.getByRole("button", { name: copy.all }).click();
    assert.equal(await scope.locator("nav button").count(), 5);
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
  assert.equal(await scope.locator("nav button").count(), 5);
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
      assert.equal(await scope.locator("nav button").count(), 5);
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
        assert.equal(await scope.locator("nav button").count(), 5, `${locale} ${event} keeps all beaches`);
        assert.equal((await mapsState(page)).cameras.length, before, `${locale} ${event} ignores the late camera update`);
      }
      assert.equal(await locationCalls(page), 3);
      assert.deepEqual(clips, []);
    } finally { await context.close(); }
  }
});

test("map discovery: Escape restores focus to a replacement pin or the collapsed catalogue", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    const { page, context, app, clips } = await openDiscovery(browser, PHONE, locale);
    try {
      await page.goto(app);
      const scope = discovery(page);
      const catalogue = scope.locator("details");
      const summary = catalogue.locator("summary");
      await summary.press("Enter");
      const row = catalogue.locator("button[data-spot]").first();
      const id = await row.getAttribute("data-spot");
      await row.press("Enter");
      await page.waitForFunction(() => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= 12);
      const close = preview(page).getByRole("button", { name: tr("landingDismissPreview") });
      await close.press("Enter");
      await summary.press("Enter");
      const pin = mapFrame(page).locator(`button[data-beach="${id}"]`);
      await pin.press("Enter");
      await close.press("Escape");
      await assertVisibleFocus(pin);
      await pin.press("Enter");
      await scope.getByRole("button", { name: tr("landingBeachList"), exact: true }).press("Enter");
      await close.press("Escape");
      await assertVisibleFocus(summary);
      assert.equal(await catalogue.getAttribute("open"), null);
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

test("map discovery: short phone at 200% text can open and close every catalogue beach", { timeout: 125_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const viewport = { width: 320, height: 568 };
  const { page, app, clips } = await openDiscovery(browser, viewport, "es-CR");
  await page.goto(app);
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await discovery(page).getByRole("button", { name: "Lista", exact: true }).click();
  assert.equal(await mapFrame(page).isVisible(), false);
  const catalogue = discovery(page).locator("details");
  await catalogue.locator("summary").press("Enter");
  assert.equal(await catalogue.locator("button").count(), SURF_SPOTS.length);
  for (const item of SURF_SPOTS) {
    const row = catalogue.locator(`button[data-spot="${item.id}"]`);
    await row.press("Enter");
    await assertVisibleFocus(preview(page).getByRole("heading", { name: item.name, exact: true }));
    await preview(page).getByText("Aún no hay videos de BeachHero aquí.", { exact: true }).waitFor();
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
  const source = scope.getByRole("link", { name: "Download the surf beach data (JSON)", exact: true });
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
