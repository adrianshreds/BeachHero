// HERO-17 release findings on 500b9fd and e6711ae (security, accessibility and independent review), with synthetic
// locations, a simulated Google Maps and the bundled surf beach catalogue only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";
import { launchTestBrowser, localUrl } from "./lib/browser-harness.mts";
import { fakeGoogle, mapsState } from "./lib/fake-google-maps.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { toScreen, WORLD_LAT } from "../src/lib/maps/camera.ts";
import { weeklyClipFixtures } from "./lib/weekly-clip-fixture.mts";
import {
  assertReachable, bar, clipRequests, DESKTOP, expand, locationFixture, mapFrame, mini, miniIs, PHONE, pin, question, settled, showBeach, videos,
} from "./lib/home-map-page.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

type Locale = "en" | "es-CR";
const NEAR = { latitude: 9.251234567, longitude: -83.864321987, accuracy: 25 };
const FAR = { latitude: 48.862345671, longitude: 2.352345679, accuracy: 25 };
const COPY = {
  en: {
    title: "Show clips near you?", later: "Not now", allow: "Allow location check", map: "Map", list: "List", use: "Use my location",
    note: "BeachHero checks on your device. Your exact location is never sent or saved; Google Maps receives the public beach area the map then shows.",
    found: "Showing Playa Dominical and Playa Chamon, near you.", download: "Download the surf beach data (JSON)",
  },
  "es-CR": {
    title: "¿Mostrar videos cerca de usted?", later: "Ahora no", allow: "Permitir la verificación de ubicación", map: "Mapa", list: "Lista", use: "Usar mi ubicación",
    note: "BeachHero lo verifica en su dispositivo. Su ubicación exacta nunca se envía ni se guarda; Google Maps recibe la zona de playas públicas que luego muestra el mapa.",
    found: "Se muestran Playa Dominical y Playa Chamon, cerca de usted.", download: "Descargar los datos de las playas de surf (JSON)",
  },
} as const;
const FIVE = ["tamarindo", "santa-teresa", "dominical", "uvita", "pavones"] as const;
const esterillos = SURF_SPOTS.find(({ id }) => id === "playa-esterillos-oeste-w1086829186")!;
const CATALOGUE = new URL("../src/data/surf-spots/cr-pacific.json", import.meta.url);

async function open(browser: Browser, viewport: { width: number; height: number }, locale: Locale, phone = viewport.width < 700) {
  const app = localUrl("APP_URL");
  const context = await browser.newContext({ viewport, locale: "en-US", isMobile: phone, hasTouch: phone });
  if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await fakeGoogle(page);
  const location = await locationFixture(page, NEAR, FAR);
  const clips = clipRequests(page);
  const sent: string[] = [];
  page.on("request", (request) => { sent.push(`${request.method()} ${request.url()} ${request.postData() ?? ""}`); });
  await page.goto(app, { waitUntil: "networkidle" });
  await settled(page);
  sent.length = 0;
  return { page, context, location, clips, sent, app };
}

// What assistive technology gets: Chromium's own computed name and description.
async function accessible(page: Page, selector: string) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { nodes } = await session.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
    const node = nodes[0] as { name?: { value?: string }; description?: { value?: string } };
    return { name: node.name?.value ?? "", description: node.description?.value ?? "" };
  } finally {
    await session.detach();
  }
}

// Everything the page has handed the simulated provider that moves the picture.
async function moves(page: Page) {
  const state = await mapsState(page);
  return { cameras: state.cameras.length, fits: state.fits.length, pans: state.pans.length, zooms: state.zooms.length, last: state.cameras.at(-1) };
}
const nearBeaches = (camera: { center: { lat: number; lng: number } } | undefined) =>
  Boolean(camera) && Math.abs(camera!.center.lat - 9.2) < 0.5 && Math.abs(camera!.center.lng + 83.8) < 0.5;
// The map's last camera once it has come to rest at the beaches found (a flight takes a moment to start).
async function restsAtBeaches(page: Page) {
  await page.waitForFunction(() => {
    const last = (window as unknown as { __maps: { cameras: { center: { lat: number; lng: number } }[] } }).__maps.cameras.at(-1);
    return Boolean(last) && Math.abs(last!.center.lat - 9.2) < 0.5 && Math.abs(last!.center.lng + 83.8) < 0.5;
  }, undefined, { timeout: 5_000 }).catch(() => undefined);
  await settled(page);
  return nearBeaches((await moves(page)).last);
}

test("HERO-17 privacy: the Allow card says the exact location stays local and Google gets the beach area, also to assistive tech", { timeout: 90_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const viewport of [DESKTOP, PHONE]) {
    for (const locale of ["en", "es-CR"] as const) {
      const { page, context, location } = await open(browser, viewport, locale);
      const where = `${viewport.width}px ${locale}`;
      const copy = COPY[locale];
      const card = question(page, copy.title);
      await card.waitFor();
      assert.equal(await card.locator("#landing-ask-note").textContent(), copy.note, where);
      // The note is the description of the card and of the Allow control itself.
      assert.deepEqual(await accessible(page, ".landing-ask"), { name: copy.title, description: copy.note }, `card, ${where}`);
      assert.deepEqual(await accessible(page, ".landing-ask-allow"), { name: copy.allow, description: copy.note }, `Allow, ${where}`);
      // All of it is on screen inside the card, on the map.
      await card.scrollIntoViewIfNeeded();
      const [note, box] = [(await card.locator("#landing-ask-note").boundingBox())!, (await card.boundingBox())!];
      assert.ok(note.y >= box.y && note.y + note.height <= box.y + box.height && note.y >= 0 && note.y + note.height <= viewport.height,
        `note shown in full inside the card, ${where}: ${JSON.stringify({ note, box })}`);
      assert.equal(await location.calls(), 0, "no location call before Allow");
      await context.close();
    }
  }
});

test("HERO-17 privacy: in the List a nearby result stays on the page; the map moves only once the visitor opens it", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const viewport of [DESKTOP, PHONE]) {
    for (const locale of ["en", "es-CR"] as const) {
      const { page, context, location, clips, sent } = await open(browser, viewport, locale);
      const where = `${viewport.width}px ${locale}`;
      const copy = COPY[locale];
      await page.getByRole("button", { name: copy.list, exact: true }).click();
      await mapFrame(page).waitFor({ state: "hidden" });
      const before = await moves(page);
      await page.getByRole("button", { name: copy.use, exact: true }).click();
      await bar(page).filter({ hasText: copy.found }).waitFor();
      assert.equal(await location.calls(), 1);
      assert.deepEqual(await page.locator("[data-nearby]").evaluateAll((cards) => cards.map((card) => card.getAttribute("data-nearby"))), ["dominical", "uvita"], where);
      // A few frames for any late effect: still nothing handed to the provider.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));
      const listed = await moves(page);
      assert.deepEqual({ ...listed, last: undefined }, { ...before, last: undefined }, `no provider camera while the List is open, ${where}`);
      // Opening the Map: it starts at the beaches found, in one move.
      await page.getByRole("button", { name: copy.map, exact: true }).click();
      assert.ok(await restsAtBeaches(page), `the map shows the beaches found once opened, ${where}`);
      const shown = await moves(page);
      assert.equal(await mapFrame(page).getAttribute("data-map-view"), "area");
      assert.ok(shown.cameras > listed.cameras, where);
      // The match itself loaded no clip and asked the server nothing.
      assert.deepEqual(clips, [], `no clip request from the location match, ${where}`);
      assert.equal(await videos(page).count(), 0);
      // Nothing that left the page carried the exact position, and no app API heard about the match.
      assert.deepEqual(sent.filter((line) => /9\.2512|83\.8643|\/api\//.test(line)), [], `no request about the match, ${where}`);
      await context.close();
    }
  }
});

test("HERO-17 privacy: switching views while the location lookup is pending, either way, keeps the camera with the visible map", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const viewport of [DESKTOP, PHONE]) {
    const locale = viewport === DESKTOP ? "en" : "es-CR";
    const copy = COPY[locale];
    const where = `${viewport.width}px ${locale}`;
    // Map, Allow, then List before the answer comes: the answer moves nothing until the Map is open again.
    {
      const { page, context, location, clips } = await open(browser, viewport, locale);
      await location.mode("pending");
      await question(page, copy.title).getByRole("button", { name: copy.allow }).click();
      await page.waitForFunction(() => (window as unknown as { locationFixture: { finish?: unknown } }).locationFixture.finish !== undefined);
      await page.getByRole("button", { name: copy.list, exact: true }).click();
      await mapFrame(page).waitFor({ state: "hidden" });
      const before = await moves(page);
      await location.finish();
      await bar(page).filter({ hasText: copy.found }).waitFor();
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));
      const listed = await moves(page);
      assert.deepEqual({ ...listed, last: undefined }, { ...before, last: undefined }, `no provider camera from a late answer in the List, ${where}`);
      await page.getByRole("button", { name: copy.map, exact: true }).click();
      assert.ok(await restsAtBeaches(page), `Map opened after the answer: at the beaches found, ${where}`);
      assert.deepEqual(clips, []);
      await context.close();
    }
    // List, Use my location, then Map before the answer comes: the visible map goes to the beaches found.
    {
      const { page, context, location, clips } = await open(browser, viewport, locale);
      await page.getByRole("button", { name: copy.list, exact: true }).click();
      await location.mode("pending");
      await page.getByRole("button", { name: copy.use, exact: true }).click();
      await page.waitForFunction(() => (window as unknown as { locationFixture: { finish?: unknown } }).locationFixture.finish !== undefined);
      await page.getByRole("button", { name: copy.map, exact: true }).click();
      await mapFrame(page).waitFor();
      await location.finish();
      await bar(page).filter({ hasText: copy.found }).waitFor();
      assert.ok(await restsAtBeaches(page), `Map opened before the answer: at the beaches found, ${where}`);
      assert.equal(await mapFrame(page).getAttribute("data-map-view"), "area");
      assert.deepEqual(clips, [], `no clip request from the location match, ${where}`);
      assert.equal(await videos(page).count(), 0);
      await context.close();
    }
  }
});

// The surf beach's own marker, once the map has come to rest on it. A timeout says what the map showed.
async function spotMarker(page: Page, id: string, where: string) {
  const dot = page.locator(`button.landing-spot[data-spot="${id}"]`);
  try {
    await dot.waitFor({ timeout: 8_000 });
  } catch {
    const state = await page.evaluate((position) => {
      const fake = (window as unknown as { __fakeMap?: { zoom: number; center: unknown; element: HTMLElement; project(p: unknown): { x: number; y: number } } }).__fakeMap;
      const frame = document.querySelector(".landing-map");
      return {
        moving: frame?.hasAttribute("data-moving"), view: frame?.getAttribute("data-map-view"), zoom: fake?.zoom, center: fake?.center,
        box: fake && [fake.element.clientWidth, fake.element.clientHeight], at: fake?.project(position),
        spots: document.querySelectorAll("button.landing-spot").length, groups: document.querySelectorAll("button.landing-spot-cluster").length,
        top: (document.querySelector(".landing-top") as HTMLElement | null)?.offsetHeight, focus: document.activeElement?.id || document.activeElement?.className,
        card: (() => { const box = document.querySelector(".landing-spot-card")?.getBoundingClientRect(); return box && [Math.round(box.top), Math.round(box.height), document.querySelector(".landing-spot-card")?.hasAttribute("data-below")]; })(),
        map: (() => { const box = fake?.element.getBoundingClientRect(); return box && [Math.round(box.top), Math.round(box.bottom)]; })(),
      };
    }, esterillos.position);
    assert.fail(`no marker for ${id} at ${where}: ${JSON.stringify(state)}`);
  }
  return dot;
}

test("HERO-17 phone layout: the longer consent card leaves the whole world, the Costa Rica marker and tap-to-play clear, in both languages", { timeout: 240_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const fixtures = await weeklyClipFixtures(fx);
  t.after(fixtures.cleanup);
  const clip = await fixtures.publish("dominical", "Synthetic consent-layout clip", 2);
  for (const viewport of [PHONE, { width: 320, height: 640 }, { width: 360, height: 640 }]) {
    for (const locale of ["en", "es-CR"] as const) {
      const { page, context, location, clips } = await open(browser, viewport, locale, true);
      const where = `${viewport.width}x${viewport.height} ${locale}`;
      const copy = COPY[locale];
      const card = question(page, copy.title);
      await card.waitFor();
      assert.equal(await card.locator("#landing-ask-note").textContent(), copy.note, `the full disclosure, ${where}`);
      await page.waitForFunction(() => document.querySelector(".landing-map")?.getAttribute("data-stage") === "world");
      await settled(page);
      // Pole to pole under the card and above the attribution, every longitude once (simulated projection).
      const frame = (await mapFrame(page).boundingBox())!;
      const cardBox = (await card.boundingBox())!;
      const opening = (await mapsState(page)).cameras.at(-1)!;
      const size = { w: frame.width, h: frame.height };
      const down = [toScreen({ lat: WORLD_LAT, lng: 0 }, opening, size).y, toScreen({ lat: -WORLD_LAT, lng: 0 }, opening, size).y];
      const cardEnd = cardBox.y + cardBox.height - frame.y;
      assert.ok(down[0] >= cardEnd - 0.5 && down[1] <= size.h - 40 + 0.5, `the world clear of the card (to ${cardEnd}) and the attribution, ${where}: ${down}`);
      assert.ok(Math.abs(256 * 2 ** opening.zoom - size.w) <= 1, `one world wide, ${where}`);
      // The Costa Rica entry point is a reachable button, uncovered, once the visitor scrolls to the map.
      await mapFrame(page).evaluate((element) => element.scrollIntoView({ block: "end", behavior: "instant" }));
      await frames(page);
      const entry = await onTop(page, "button.landing-cluster");
      assert.ok(entry.ok, `Costa Rica marker uncovered, ${where}: ${entry.detail}`);
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/phone-consent-world-${viewport.width}x${viewport.height}-${locale}.png` });
      // Tap it: the beaches open clear of the card; a tap on Playa Dominical plays its synthetic clip.
      await expand(page, "tap");
      await showBeach(page, "dominical", "tap");
      // Every beach with its own button now is reachable (a narrow phone may keep two in a group marker).
      const own = await page.locator("button.landing-map-pin").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-beach")!));
      assert.ok(own.includes("dominical") && own.every((id) => (FIVE as readonly string[]).includes(id)), `${where}: ${own}`);
      await assertReachable(page, own, where);
      assert.deepEqual(clips, [], `no clip before a tap on a beach, ${where}`);
      await pin(page, "dominical").tap();
      await miniIs(page, "Playa Dominical", clip);
      assert.deepEqual(clips, [clip], `the tapped beach's clip only, ${where}`);
      const playerBox = (await mini(page).boundingBox())!;
      if (await card.count()) {
        const now = (await card.boundingBox())!;
        assert.ok(playerBox.y >= now.y + now.height || playerBox.y + playerBox.height <= now.y, `the player does not cover the question card, ${where}`);
      }
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/phone-consent-play-${viewport.width}x${viewport.height}-${locale}.png` });
      assert.equal(await location.calls(), 0, `no location call without Allow, ${where}`);
      await context.close();
    }
  }
});

const frames = (page: Page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

// Whether an element is really on screen and on top: every sample point inside the viewport hits it.
async function onTop(page: Page, selector: string) {
  return page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const points = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([x, y]) => [rect.x + rect.width * x, rect.y + rect.height * y]);
    const inside = rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
    const misses = points.map(([x, y]) => document.elementFromPoint(x, y)).filter((hit) => !element.contains(hit));
    const hits = misses.length === 0;
    const over = misses.map((hit) => hit ? `${hit.tagName.toLowerCase()}.${String(hit.className).split(" ")[0]}` : "outside").join(",");
    return { ok: inside && hits, detail: `${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}x${Math.round(rect.height)} in ${innerWidth}x${innerHeight}, hits ${hits}${over ? ` (under ${over})` : ""}` };
  });
}

test("HERO-17 accessibility: every surf beach opens from the List by keyboard, and closing returns focus to a visible control", { timeout: 180_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const viewport of [DESKTOP, PHONE]) {
    for (const locale of ["en", "es-CR"] as const) {
      const { page, context, clips } = await open(browser, viewport, locale);
      const where = `${viewport.width}px ${locale}`;
      const copy = COPY[locale];
      const card = page.locator(".landing-spot-card");
      const listSwitch = page.getByRole("button", { name: copy.list, exact: true });
      // The world view's Tab order has no surf beach markers in it.
      assert.equal(await page.locator(".landing-spot:not([tabindex='-1']), .landing-spot-cluster:not([tabindex='-1'])").count(), 0);
      await listSwitch.click();
      const rows = page.locator(".landing-spot-list button.landing-spot-show");
      assert.equal(await rows.count(), SURF_SPOTS.length);
      const row = page.locator(`.landing-spot-list button[data-spot="${esterillos.id}"]`);
      assert.match((await accessible(page, `.landing-spot-list button[data-spot="${esterillos.id}"]`)).name,
        locale === "en" ? /^Playa Esterillos Oeste, Parrita, Puntarenas\. Show on the map$/ : /^Playa Esterillos Oeste, Parrita, Puntarenas\. Ver en el mapa$/, where);
      // Keyboard: Enter on the row opens the Map at that beach with its card, focus on the card's heading.
      await row.focus();
      await page.keyboard.press("Enter");
      await card.waitFor();
      await settled(page);
      assert.equal(await page.getByRole("button", { name: copy.map, exact: true }).getAttribute("aria-pressed"), "true");
      assert.equal(await card.getAttribute("data-spot"), esterillos.id);
      const focused = await page.evaluate(() => {
        const active = document.activeElement;
        return { ok: active?.id === "landing-spot-title" && active.matches(":focus-visible"), on: `${active?.tagName}#${active?.id}.${active?.className}`,
          below: document.querySelector(".landing-spot-card")?.hasAttribute("data-below") };
      });
      assert.ok(focused.ok, `heading focused and visibly so, ${where}: ${JSON.stringify(focused)}`);
      const heading = await onTop(page, "#landing-spot-title");
      assert.ok(heading.ok, `card heading on screen, ${where}: ${heading.detail}`);
      const dot = await spotMarker(page, esterillos.id, where);
      assert.equal(await dot.getAttribute("data-selected"), "true", `its own marker shows it, ${where}`);
      // Clear of the location question card and the beach card: the marker itself is what a finger reaches there.
      const marked = await onTop(page, `button.landing-spot[data-spot="${esterillos.id}"]`);
      assert.ok(marked.ok, `its marker is uncovered, ${where}: ${marked.detail}`);
      if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/spot-keyboard-${where.replace(/\s+/g, "-")}.png` });
      // Escape: back to the List switch (the row is gone while the map shows), in view.
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.closest(".landing-map-switcher") !== null);
      assert.ok(await listSwitch.evaluate((button) => document.activeElement === button), `focus on the List switch after Escape, ${where}`);
      await frames(page);
      const shownSwitch = await onTop(page, ".landing-map-switcher button[aria-pressed='false']");
      assert.ok(shownSwitch.ok, `List switch on screen, ${where}: ${shownSwitch.detail}`);
      // Again, then Tab to Close and Enter: the same return.
      await page.keyboard.press("Enter");
      await row.focus();
      await page.keyboard.press("Enter");
      await card.waitFor();
      const close = card.getByRole("button");
      while (!(await close.evaluate((button) => document.activeElement === button))) await page.keyboard.press("Tab");
      assert.ok(await close.evaluate((button) => button.matches(":focus-visible")));
      await page.keyboard.press("Enter");
      await card.waitFor({ state: "detached" });
      assert.ok(await listSwitch.evaluate((button) => document.activeElement === button), `focus on the List switch after Close, ${where}`);
      // A pointer opens it from its marker; keyboard Close and Escape give focus back to that marker.
      await page.getByRole("button", { name: copy.map, exact: true }).click();
      await dot.waitFor();
      for (const how of ["Close", "Escape"] as const) {
        if (viewport === PHONE) await dot.tap(); else await dot.click();
        await card.waitFor();
        if (how === "Close") {
          await close.focus();
          await page.keyboard.press("Enter");
        } else await page.keyboard.press("Escape");
        await card.waitFor({ state: "detached" });
        await page.waitForFunction((id) => document.activeElement?.getAttribute("data-spot") === id, esterillos.id);
        await frames(page);
        assert.ok((await onTop(page, `button.landing-spot[data-spot="${esterillos.id}"]`)).ok, `${how}: focus back on the visible marker, ${where}`);
      }
      assert.deepEqual(clips, []);
      await context.close();
    }
  }
});

test("HERO-17 accessibility: at 200% text the surf beach card keeps its heading, text and whole Close reachable", { timeout: 240_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 500 }, { width: 768, height: 900 }]) {
    for (const locale of ["en", "es-CR"] as const) {
      const { page, context } = await open(browser, viewport, locale);
      const where = `${viewport.width}x${viewport.height} ${locale} 200%`;
      const copy = COPY[locale];
      await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
      const card = page.locator(".landing-spot-card");
      for (const how of ["list", "marker"] as const) {
        if (how === "list") {
          await page.getByRole("button", { name: copy.list, exact: true }).click();
          await page.locator(`.landing-spot-list button[data-spot="${esterillos.id}"]`).focus();
          await page.keyboard.press("Enter");
        } else {
          // The location question can fill a short phone's map at this size: the visitor answers it first.
          const ask = question(page, copy.title);
          if (await ask.count()) {
            await ask.getByRole("button", { name: copy.later, exact: true }).click();
            await ask.waitFor({ state: "detached" });
            await settled(page);
          }
          const dot = page.locator(`button.landing-spot[data-spot="${esterillos.id}"]`);
          await dot.scrollIntoViewIfNeeded();
          if (viewport.width < 700) await dot.tap(); else await dot.click();
        }
        await card.waitFor();
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const state = await card.evaluate((element) => ({ below: element.hasAttribute("data-below"), focused: document.activeElement?.id === "landing-spot-title" }));
        assert.ok(state.focused, `${how}: heading focused, ${where}`);
        if (how === "list") {
          const heading = await onTop(page, "#landing-spot-title");
          assert.ok(heading.ok, `${how}: heading on screen once focused, ${where}: ${heading.detail}`);
        }
        // Each part of the card, brought into view, is on top and not cut off by the map's frame; Close with
        // its whole focus ring.
        for (const part of ["#landing-spot-title", ".landing-spot-card > p:nth-of-type(1)", ".landing-spot-card > p:nth-of-type(2)", ".landing-spot-source", ".landing-spot-close"]) {
          await page.locator(part).evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
          const seen = await onTop(page, part);
          assert.ok(seen.ok, `${how}: ${part} reachable, ${where} (card ${state.below ? "below the map" : "on the map"}): ${seen.detail}`);
        }
        const close = page.locator(".landing-spot-close");
        await close.focus();
        const ring = await close.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          const ring = 6;
          let clipped = false;
          for (let node = button.parentElement; node; node = node.parentElement) {
            if (getComputedStyle(node).overflow === "visible") continue;
            const box = node.getBoundingClientRect();
            if (rect.left - ring < box.left || rect.right + ring > box.right || rect.top - ring < box.top || rect.bottom + ring > box.bottom) clipped = true;
          }
          return { clipped, width: rect.width, height: rect.height, inView: rect.top - ring >= 0 && rect.bottom + ring <= innerHeight };
        });
        assert.ok(!ring.clipped && ring.inView && ring.width >= 44 && ring.height >= 44, `${how}: whole Close and focus ring visible, ${where}: ${JSON.stringify(ring)}`);
        if (process.env.BH_SHOT) await page.screenshot({ path: `${process.env.BH_SHOT}/spot-200-${how}-${viewport.width}x${viewport.height}-${locale}.png` });
        await page.keyboard.press("Enter");
        await card.waitFor({ state: "detached" });
        await frames(page);
        const back = await page.evaluate(() => document.activeElement?.matches(".landing-map-switcher button, button.landing-spot") ?? false);
        assert.ok(back, `${how}: focus back on the origin or the Map/List switch, ${where}`);
        // Leave the map at the coast for the marker round.
        if (how === "list") await settled(page);
      }
      await context.close();
    }
  }
});

test("HERO-17 licence: the surf beach catalogue is offered as the exact file, to guests, from a link beside its credit", { timeout: 60_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const file = await readFile(CATALOGUE, "utf8");
  const { page, context, app } = await open(browser, DESKTOP, "en");
  // A guest request: no session, no cookies set, the same bytes as the bundled file.
  const response = await context.request.get(`${app}/data/surf-spots/cr-pacific.json`, { headers: { cookie: "" } });
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-type"] ?? "", /^application\/json/);
  assert.equal(response.headers()["set-cookie"], undefined);
  const body = await response.text();
  assert.equal(body, file, "the download is the catalogue file itself");
  const data = JSON.parse(body) as { count: number; spots: { id: string }[]; sources: { id: string; licence?: string; text?: string }[] };
  assert.equal(data.count, 36);
  assert.deepEqual(data.spots.map(({ id }) => id), SURF_SPOTS.map(({ id }) => id), "the same 36 spots the map draws");
  const osm = data.sources.find(({ id }) => id === "osm")!;
  assert.deepEqual([osm.licence, osm.text], ["ODbL 1.0", "© OpenStreetMap contributors"]);
  // The link, beside the OSM/ODbL credit, in Map and List, in both languages; it downloads that file.
  for (const locale of ["en", "es-CR"] as const) {
    const visit = locale === "en" ? { page, context } : await open(browser, DESKTOP, locale);
    for (const view of ["map", "list"] as const) {
      if (view === "list") await visit.page.getByRole("button", { name: COPY[locale].list, exact: true }).click();
      const link = visit.page.locator(".landing-map-credit a[href='/data/surf-spots/cr-pacific.json']");
      assert.equal(await link.textContent(), COPY[locale].download, `${locale} ${view}`);
      assert.equal(await link.evaluate((element) => element.previousElementSibling?.getAttribute("href")), "https://opendatacommons.org/licenses/odbl/1-0/");
    }
    const [download] = await Promise.all([visit.page.waitForEvent("download"), visit.page.locator(".landing-map-credit a[href='/data/surf-spots/cr-pacific.json']").click()]);
    assert.equal(download.suggestedFilename(), "cr-pacific.json");
    assert.equal(await readFile((await download.path())!, "utf8"), file, `${locale}: downloaded file`);
    if (locale !== "en") await visit.context.close();
  }
  // Signed out, a fresh context with no cookies at all gets it too.
  const guest = await browser.newContext();
  const fresh = await guest.request.get(`${app}/data/surf-spots/cr-pacific.json`);
  assert.equal(fresh.status(), 200);
  assert.equal(await fresh.text(), file);
  await guest.close();
  await context.close();
});

test("HERO-17 privacy: List during the nearby flight stops the camera there; Map then takes the destination at once", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const copy = COPY[locale];
    const where = `${PHONE.width}px ${locale}`;
    const { page, context, location, clips } = await open(browser, PHONE, locale);
    await location.mode("pending");
    await question(page, copy.title).getByRole("button", { name: copy.allow }).click();
    await page.waitForFunction(() => (window as unknown as { locationFixture: { finish?: unknown } }).locationFixture.finish !== undefined);
    // The answer starts the flight to the beaches found, and List is activated in the same moment the flight
    // starts (the top card's change of size ends a flight early on its own, so a later press can miss it).
    const flying = await page.evaluate((name) => new Promise<boolean>((resolve) => {
      const frame = document.querySelector(".landing-map")!;
      const list = [...document.querySelectorAll<HTMLButtonElement>(".landing-map-switcher button")].find((button) => button.textContent?.trim() === name)!;
      const watch = new MutationObserver(() => {
        if (!frame.hasAttribute("data-moving")) return;
        watch.disconnect();
        list.click();
        resolve(true);
      });
      watch.observe(frame, { attributes: true, attributeFilter: ["data-moving"] });
      setTimeout(() => { watch.disconnect(); resolve(false); }, 3_000);
      (window as unknown as { locationFixture: { finish(): void } }).locationFixture.finish();
    }), copy.list);
    await mapFrame(page).waitFor({ state: "hidden" });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const hidden = await moves(page);
    assert.ok(flying && hidden.cameras > 0 && !nearBeaches(hidden.last), `List pressed during the flight, ${where}: ${JSON.stringify({ flying, hidden })}`);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1_400)));
    const later = await moves(page);
    assert.deepEqual(later, hidden, `no provider camera while the List shows, ${where}`);
    // Map again: the destination, at once (no flight resumed from where it stopped).
    await page.getByRole("button", { name: copy.map, exact: true }).click();
    assert.ok(await restsAtBeaches(page), `Map shows the beaches found, ${where}`);
    const shown = (await mapsState(page)).cameras.slice(hidden.cameras);
    assert.ok(shown.length > 0 && shown.every((camera) => nearBeaches(camera) && camera.zoom >= 10), `the destination taken at once, ${where}: ${JSON.stringify(shown)}`);
    assert.equal(await mapFrame(page).getAttribute("data-moving"), null, `no flight resumed, ${where}`);
    assert.equal(await mapFrame(page).getAttribute("data-map-view"), "area");
    assert.deepEqual(clips, [], `no clip request, ${where}`);
    await context.close();
  }
});

test("HERO-17 accessibility: Escape keeps focus the visitor took out of the surf beach card; from inside it, focus returns to a visible opener", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const copy = COPY[locale];
    const where = `${PHONE.width}px ${locale}`;
    const { page, context, location } = await open(browser, PHONE, locale);
    const card = page.locator(".landing-spot-card");
    const listSwitch = page.getByRole("button", { name: copy.list, exact: true });
    const openFromList = async () => {
      await listSwitch.click();
      await page.locator(`.landing-spot-list button[data-spot="${esterillos.id}"]`).focus();
      await page.keyboard.press("Enter");
      await card.waitFor();
      await settled(page);
      assert.ok(await page.evaluate(() => document.activeElement?.id === "landing-spot-title"), `card heading focused, ${where}`);
    };
    await openFromList();
    // Tab out of the card to the footer's Privacy link, the card still open.
    const privacy = page.locator(".site-footer a[href='/privacy']");
    for (let i = 0; i < 120 && !(await privacy.evaluate((link) => document.activeElement === link)); i++) await page.keyboard.press("Tab");
    assert.ok(await privacy.evaluate((link) => document.activeElement === link && link.matches(":focus-visible")), `keyboard reached the Privacy link, ${where}`);
    const scrolled = await page.evaluate(() => scrollY);
    await page.keyboard.press("Escape");
    await frames(page);
    assert.ok(await privacy.evaluate((link) => document.activeElement === link), `Escape left focus on the Privacy link, ${where}`);
    assert.equal(await page.evaluate(() => scrollY), scrolled, `Escape did not scroll back to the map, ${where}`);
    assert.equal(await card.count(), 1, `the card stays open, ${where}`);
    // Back into the card by keyboard (Shift+Tab to its Close): Escape there returns focus to the visible List switch.
    const close = card.getByRole("button");
    for (let i = 0; i < 120 && !(await close.evaluate((button) => document.activeElement === button)); i++) await page.keyboard.press("Shift+Tab");
    assert.ok(await close.evaluate((button) => document.activeElement === button), `keyboard back on the card's Close, ${where}`);
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.closest(".landing-map-switcher") !== null);
    assert.ok(await listSwitch.evaluate((button) => document.activeElement === button), `focus on the List switch, ${where}`);
    await frames(page);
    const shownSwitch = await onTop(page, ".landing-map-switcher button[aria-pressed='false']");
    assert.ok(shownSwitch.ok, `List switch on screen, ${where}: ${shownSwitch.detail}`);
    assert.equal(await location.calls(), 0);
    await context.close();
  }
});

// The 14 surf beaches whose group sits under the Santa Teresa label at zoom 7 on a phone: each opens from the List.
const UNDER_SANTA_TERESA = ["playa-coco-r6997830", "playa-cementerio-r6997832", "playa-nosara-w411846810", "playa-pelada-r6911876",
  "playa-guiones-w468979654", "playa-barrigona-w147683406", "playa-bejuco-w430493153", "playa-san-miguel-w469268533", "playa-coyote-w469266719",
  "playa-caletas-w1143701147", "playa-hermosa-w932522416", "playa-cedro-w932628137", "playa-del-carmen-w378235947", "playa-cabuya-w932628138"];

test("HERO-17 accessibility: the surf beaches grouped under the Santa Teresa label each open from the List, centred and uncovered", { timeout: 240_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const copy = COPY[locale];
    const { page, context, location, clips } = await open(browser, PHONE, locale);
    const card = page.locator(".landing-spot-card");
    for (const id of UNDER_SANTA_TERESA) {
      const where = `${PHONE.width}px ${locale} ${id}`;
      const spot = SURF_SPOTS.find((entry) => entry.id === id)!;
      await page.getByRole("button", { name: copy.list, exact: true }).click();
      await page.locator(`.landing-spot-list button[data-spot="${id}"]`).focus();
      await page.keyboard.press("Enter");
      await card.waitFor();
      await settled(page);
      assert.equal(await card.getAttribute("data-spot"), id, where);
      assert.equal(await card.getByRole("heading", { level: 3 }).textContent(), spot.name, where);
      assert.ok(await page.evaluate(() => document.activeElement?.id === "landing-spot-title"), `heading focused, ${where}`);
      // Its own marker, or the one it shares with a beach a few metres away, is what a finger reaches there.
      const marker = page.locator(`button.landing-spot[data-spot="${id}"], button.landing-spot-cluster[data-spots~="${id}"]`);
      await marker.first().waitFor();
      const hit = await onTop(page, `button.landing-spot[data-spot="${id}"], button.landing-spot-cluster[data-spots~="${id}"]`);
      assert.ok(hit.ok, `its marker is uncovered, ${where}: ${hit.detail}`);
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "detached" });
    }
    assert.equal(await location.calls(), 0);
    assert.deepEqual(clips, []);
    await context.close();
  }
});
