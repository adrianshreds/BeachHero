// Homepage discovery, synthetic public clips and a deterministic map projection.
import assert from "node:assert/strict";
import { rename, writeFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { translations } from "../src/lib/i18n/messages.ts";
import { LANDING_BEACH_IDS } from "../src/lib/landing-beach.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";

/** The featured beaches, in the order Home lists them. */
const FEATURED: readonly string[] = LANDING_BEACH_IDS;
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { mapsState } from "./lib/fake-google-maps.mts";
import { weeklyClipFixtures } from "./lib/weekly-clip-fixture.mts";
import { assertVisibleFocus, clipUrl, DESKTOP, discovery, listBeach, mapFrame, openDiscovery, PHONE, preview, reachChosenHeading, stubLocation } from "./lib/home-map-page.mts";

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
  assert.equal(await list.getByRole("button").count(), 5 + SURF_SPOTS.length);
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
  await reachChosenHeading(page, preview(page).getByRole("heading", { name: "Playa Chaman", exact: true }));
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

// The 54 catalogue beaches rank, play and fail the same way as the five (20261215000000_catalogue_beaches.sql).
const NOSARA = "playa-nosara-w411846810";
const BURICA = "punta-burica-n7567875499";
const setFault = async (scope: Record<string, boolean> | null) => {
  await writeFile(`${fx.faultPath}.next`, JSON.stringify(scope), { mode: 0o600 });
  await rename(`${fx.faultPath}.next`, fx.faultPath);
};

test("map discovery: a catalogue beach shows its weekly clip on request, its empty week, and a failed weekly read", { timeout: 200_000 }, async (t) => {
  const seeds = await weeklyClipFixtures(fx);
  const weekly = await seeds.publish(NOSARA, "Synthetic Nosara weekly clip", 2);
  await seeds.publish(BURICA, "Synthetic Burica clip outside the week", 200);
  t.after(async () => { await setFault(null); await seeds.cleanup(); });
  const browser = await launchTestBrowser(t);
  const ids = [...LANDING_BEACH_IDS, ...SURF_SPOTS.map(({ id }) => id).filter((id) => !FEATURED.includes(id))];
  for (const [viewport, locale] of [[DESKTOP, "en"], [PHONE, "es-CR"]] as const) {
    await t.test(`${locale} ${viewport.width}px`, async () => {
      const tr = translations(locale);
      await setFault(null);
      const { page, app, clips, context } = await openDiscovery(browser, viewport, locale);
      try {
        await page.goto(app);
        await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
        const rows = discovery(page).locator("nav button[data-beach]");
        assert.deepEqual(await rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-beach"))), ids, "one row per place");
        const panel = preview(page);

        const nosara = listBeach(page, NOSARA);
        assert.deepEqual((await nosara.locator("span").allTextContents()), ["Nicoya, Guanacaste", tr("landingWeeklyShakaOne", { count: 1 })]);
        await nosara.press("Enter");
        await assertVisibleFocus(panel.getByRole("heading", { name: "Nosara" }));
        assert.equal(await panel.getAttribute("data-preview-kind"), "spot");
        await panel.getByText("Nicoya, Guanacaste", { exact: true }).waitFor();
        await panel.getByText(tr("landingWeeklyShakaOne", { count: 1 }), { exact: true }).waitFor();
        assert.equal(await panel.getByText(tr("spotNoClips"), { exact: true }).count(), 0);
        assert.equal(await panel.locator("video").count(), 0);
        assert.deepEqual(clips, [], "nothing is requested before Play");
        assert.equal(await panel.getByRole("link", { name: tr("landingOpenClip") }).getAttribute("href"), `/media/${weekly}`);
        assert.equal(await panel.getByRole("link", { name: tr("landingFindBeachFootage") }).getAttribute("href"), `/gallery?edit=1&beach=${NOSARA}`);
        const requested = page.waitForRequest((request) => request.url().endsWith(clipUrl(weekly)));
        await panel.getByRole("button", { name: tr("landingPlayNearbyClip"), exact: true }).press("Enter");
        await requested;
        const video = panel.locator("video");
        await video.waitFor();
        assert.equal(await video.getAttribute("src"), clipUrl(weekly));
        assert.equal(await video.getAttribute("aria-label"), tr("landingClipLabel", { beach: "Nosara" }));
        assert.deepEqual([...new Set(clips)], [clipUrl(weekly)]);

        // A clip older than the week ranks nowhere: the empty week, never "reference only".
        const burica = listBeach(page, BURICA);
        await burica.press("Enter");
        await assertVisibleFocus(panel.getByRole("heading", { name: "Punta Burica" }));
        assert.equal(await video.count(), 0, "choosing another beach stops the clip");
        await panel.getByText(tr("spotInPanama", { area: "Barú", province: "Chiriquí" }), { exact: true }).waitFor();
        await panel.getByText(tr("landingWeeklyEmpty"), { exact: true }).waitFor();
        assert.equal(await panel.getByText(tr("spotNoClips"), { exact: true }).count(), 0);
        assert.equal(await panel.getByRole("button", { name: tr("landingPlayNearbyClip") }).count(), 0);
        assert.equal(await panel.getByRole("link", { name: tr("landingOpenClip") }).count(), 0);
        assert.equal(await panel.getByRole("link", { name: tr("landingFindBeachFootage") }).getAttribute("href"), `/gallery?edit=1&beach=${BURICA}`);
        assert.deepEqual([...new Set(clips)], [clipUrl(weekly)]);

        // A failed weekly read is a failure at every place, not an empty week.
        await setFault({ weekly: true });
        await page.reload();
        await rows.first().waitFor();
        assert.equal(await rows.count(), ids.length);
        const states = await rows.evaluateAll((nodes) => nodes.map((node) => node.querySelector("span:last-child")?.textContent));
        assert.deepEqual([...new Set(states)], [tr("landingPinUnavailable")]);
        await listBeach(page, NOSARA).press("Enter");
        await panel.getByRole("alert").filter({ hasText: tr("landingWeeklyFailed") }).waitFor();
        assert.equal(await panel.getByText(tr("landingWeeklyEmpty"), { exact: true }).count(), 0);
        assert.equal(await panel.getByRole("button", { name: tr("landingPlayNearbyClip") }).count(), 0);
        assert.equal(await panel.getByRole("button", { name: tr("tryAgain"), exact: true }).count(), 1);
        assert.equal(await panel.getByRole("link", { name: tr("landingFindBeachFootage") }).getAttribute("href"), `/gallery?edit=1&beach=${NOSARA}`);
        assert.deepEqual([...new Set(clips)], [clipUrl(weekly)]);
      } finally {
        await setFault(null);
        await context.close();
      }
    });
  }
});
