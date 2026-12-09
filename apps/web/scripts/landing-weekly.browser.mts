// Homepage discovery, synthetic public clips and a deterministic map projection.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { mapsState } from "./lib/fake-google-maps.mts";
import { weeklyClipFixtures } from "./lib/weekly-clip-fixture.mts";
import { assertVisibleFocus, clipUrl, DESKTOP, discovery, listBeach, mapFrame, openDiscovery, PHONE, preview, stubLocation } from "./lib/home-map-page.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

test("map discovery: enables desktop wheel zoom and cooperative touch gestures", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const [viewport, gestureHandling] of [[DESKTOP, "greedy"], [PHONE, "cooperative"]] as const) {
    const { page, app, context } = await openDiscovery(browser, viewport);
    try {
      await page.goto(app);
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      const options = (await mapsState(page)).options.at(-1);
      assert.equal(options?.gestureHandling, gestureHandling);
      if (viewport === DESKTOP) assert.notEqual(options?.scrollwheel, false);
    } finally {
      await context.close();
    }
  }
});

test("map discovery: the coast and list are visible together, and a group zooms in without loading a clip", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const { page, app, clips } = await openDiscovery(browser);
  await page.goto(app);
  const map = mapFrame(page);
  const group = map.locator("button[data-cluster]").first();
  await group.waitFor();
  const list = discovery(page).getByRole("navigation", { name: "Beaches" });
  const [mapBox, listBox] = await Promise.all([map.boundingBox(), list.boundingBox()]);
  assert.ok(mapBox && listBox && mapBox.x + mapBox.width < listBox.x, "the list is beside the full-width map canvas");
  assert.equal(await list.getByRole("button").count(), 5);
  await page.waitForFunction(() => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= 6);
  const before = (await mapsState(page)).cameras.at(-1);
  assert.ok(before && before.center.lat > 8 && before.center.lat < 11 && before.zoom < 9);
  for (const marker of await map.locator("button[data-cluster], button[data-beach]").all()) {
    const box = await marker.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44);
    assert.ok(box.x > mapBox.x && box.y > mapBox.y && box.y + box.height < mapBox.y + mapBox.height);
  }
  assert.ok((await map.locator("button[data-beach]").allTextContents()).every((text) => text === ""), "beach names wait for closer zoom");
  await group.press("Enter");
  assert.equal(await map.evaluate((node) => document.activeElement === node), true);
  await page.waitForFunction((zoom) => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) > zoom, before.zoom);
  assert.deepEqual(clips, []);
});

test("map discovery: only explicit Play requests the selected weekly clip, and preview survives a map move", { timeout: 100_000 }, async (t) => {
  const seeds = await weeklyClipFixtures(fx);
  await seeds.publish("uvita", "Outside the weekly window", 200);
  const weekly = await seeds.publish("uvita", "Current weekly clip", 2);
  await seeds.publish("dominical", "A different beach", 2);
  t.after(() => seeds.cleanup());
  const browser = await launchTestBrowser(t);
  for (const [viewport, locale, copy] of [
    [DESKTOP, "en", { play: "Play clip", close: "Close beach preview", map: "Map", list: "List" }],
    [PHONE, "es-CR", { play: "Reproducir video", close: "Cerrar la vista previa de la playa", map: "Mapa", list: "Lista" }],
  ] as const) {
    const { page, app, clips, context } = await openDiscovery(browser, viewport, locale);
    await page.goto(app);
    await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
    const row = listBeach(page, "uvita");
    await row.focus();
    if (viewport === DESKTOP) await row.hover();
    assert.deepEqual(clips, []);
    await row.press("Enter");
    const panel = preview(page);
    const heading = panel.getByRole("heading", { name: "Playa Chaman" });
    await assertVisibleFocus(heading);
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    assert.deepEqual(clips, []);
    await page.waitForFunction(() => Number(document.querySelector("[data-map-zoom]")?.getAttribute("data-map-zoom")) >= 9);
    const marked = mapFrame(page).locator('button[data-beach="uvita"]');
    await marked.waitFor();
    assert.equal(await marked.getAttribute("aria-pressed"), "true");
    // The pin shows the beach name; its accessible name starts with the same name.
    assert.equal(await marked.textContent(), "Playa Chaman");
    assert.match(await marked.getAttribute("aria-label") ?? "", /^Playa Chaman · /);
    const requested = page.waitForRequest((request) => request.url().endsWith(clipUrl(weekly)));
    await panel.getByRole("button", { name: copy.play, exact: true }).press("Enter");
    const video = panel.locator("video");
    await video.waitFor();
    await assertVisibleFocus(video);
    assert.equal(await video.getAttribute("src"), clipUrl(weekly));
    await requested;
    assert.deepEqual([...new Set(clips)], [clipUrl(weekly)]);
    await page.evaluate(() => (window as unknown as { __fakeMap: { dragBy(x: number, y: number): void } }).__fakeMap.dragBy(300, 100));
    assert.equal(await video.isVisible(), true);
    await discovery(page).getByRole("button", { name: copy.list, exact: true }).click();
    assert.equal(await mapFrame(page).isVisible(), false);
    assert.equal(await video.isVisible(), true);
    await discovery(page).getByRole("button", { name: copy.map, exact: true }).click();
    await panel.getByRole("button", { name: copy.close, exact: true }).press("Enter");
    assert.equal(await video.count(), 0);
    await assertVisibleFocus(row);
    const pin = mapFrame(page).locator('button[data-beach="uvita"]');
    // A deliberate list selection recentres the map after the earlier pan.
    await row.press("Space");
    await pin.waitFor();
    await pin.press("Enter");
    await assertVisibleFocus(heading);
    await panel.getByRole("button", { name: copy.close, exact: true }).focus();
    await page.keyboard.press("Escape");
    await assertVisibleFocus(pin);
    await context.close();
  }
});

test("map discovery: when Google is unavailable, the list still opens a beach and its footage link", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const { page, app } = await openDiscovery(browser, PHONE, "en", true);
  await page.goto(app);
  await discovery(page).getByRole("status").filter({ hasText: /map is not available/i }).waitFor();
  await listBeach(page, "pavones").click();
  assert.equal(await mapFrame(page).count(), 0);
  await assertVisibleFocus(preview(page).getByRole("heading", { name: "Pavones" }));
  assert.equal(await preview(page).getByRole("link", { name: "Find footage here" }).getAttribute("href"), "/gallery?edit=1&beach=pavones");
  assert.equal(await preview(page).getByRole("button", { name: "Play clip" }).count(), 0);
});

test("map discovery: Play fits at doubled text and Allow closes the old clip", { timeout: 60_000 }, async (t) => {
  const seeds = await weeklyClipFixtures(fx);
  const clip = await seeds.publish("uvita", "Synthetic Chamon for keyboard and location", 2);
  t.after(() => seeds.cleanup());
  const browser = await launchTestBrowser(t);
  const { page, app, clips } = await openDiscovery(browser, { width: 320, height: 568 }, "es-CR");
  await stubLocation(page);
  await page.goto(app);
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await mapFrame(page).locator("button[data-cluster]").first().press("Enter");
  await listBeach(page, "uvita").press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const panel = preview(page);
  const play = panel.getByRole("button", { name: "Reproducir video", exact: true });
  await assertVisibleFocus(play);
  assert.ok(await play.evaluate((button) => {
    const { top, bottom } = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    return top >= ring && bottom + ring <= innerHeight;
  }), "the whole Play outline fits");
  const requested = page.waitForRequest((request) => request.url().endsWith(clipUrl(clip)));
  await page.keyboard.press("Enter");
  await requested;
  const video = panel.locator("video");
  await video.waitFor();
  const scope = discovery(page);
  await scope.getByRole("button", { name: "Usar mi ubicación" }).click();
  assert.equal(await video.count(), 1, "opening the permission message leaves playback alone");
  await scope.getByRole("button", { name: "Permitir la verificación de ubicación" }).click();
  assert.equal(await panel.isVisible(), false);
  assert.equal(await video.count(), 0);
  assert.deepEqual([...new Set(clips)], [clipUrl(clip)]);
});
