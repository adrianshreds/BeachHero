import assert from "node:assert/strict";
import type { Browser, Locator, Page } from "playwright";
import { fakeGoogle, MAPS_URL } from "./fake-google-maps.mts";
import { localUrl } from "./browser-harness.mts";

export const DESKTOP = { width: 1280, height: 900 };
export const PHONE = { width: 390, height: 500 };
export type Locale = "en" | "es-CR";
export const mapFrame = (page: Page) => discovery(page).locator("[data-surf-map]");
export const discovery = (page: Page) => page.locator('section[aria-labelledby="landing-beaches-heading"]');
export const preview = (page: Page) => page.locator("#landing-beach-preview");
export const listBeach = (page: Page, id: string) => discovery(page).locator(`nav button[data-beach="${id}"]`);
export const clipUrl = (id: string) => `/api/landing-clip/${id}`;

export async function openDiscovery(browser: Browser, viewport = DESKTOP, locale: Locale = "en", blocked = false,
  reducedMotion: "reduce" | "no-preference" = "reduce") {
  const app = localUrl("APP_URL");
  const phone = viewport.width < 700;
  const context = await browser.newContext({ viewport, isMobile: phone, hasTouch: phone, reducedMotion });
  await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  if (blocked) await page.route(MAPS_URL, (route) => route.abort());
  else await fakeGoogle(page);
  const clips: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/landing-clip/")) clips.push(pathname);
  });
  return { page, context, app, clips };
}

export async function assertVisibleFocus(element: Locator) {
  assert.equal(await element.evaluate((node) => document.activeElement === node), true);
  const box = await element.boundingBox();
  const size = element.page().viewportSize();
  assert.ok(box && size && box.y > 0 && box.y + box.height < size.height, `focused control fits inside the viewport (${JSON.stringify(box)} in ${JSON.stringify(size)})`);
}

// A row chosen with the map available shows its beach there. When the beach's map button and the preview
// heading fit on screen together the heading keeps focus; otherwise the selected button takes it, and pressing
// it reaches the heading. Waits for the page to stop scrolling with one of those focused, and returns which.
export function chosenFocus(page: Page) {
  return page.evaluate(() => new Promise<"heading" | "pin" | "other">((done) => {
    let last = -1;
    let still = 0;
    let frames = 0;
    const tick = () => {
      still = scrollY === last ? still + 1 : 0;
      last = scrollY;
      const active = document.activeElement as HTMLElement | null;
      const pin = Boolean(active?.matches('[data-surf-map] button[aria-pressed="true"]'));
      const box = active?.getBoundingClientRect();
      const heading = active?.id === "landing-preview-title" && box!.top > 0 && box!.bottom < innerHeight;
      if ((still >= 8 && (pin || heading)) || ++frames > 600) done(pin ? "pin" : heading ? "heading" : "other");
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}

// The heading of a row just chosen, by keyboard: directly, or through the selected map button.
export async function reachChosenHeading(page: Page, heading: Locator) {
  if (await chosenFocus(page) === "pin") await page.keyboard.press("Enter");
  await assertVisibleFocus(heading);
}

export async function stubLocation(page: Page) {
  await page.addInitScript(() => {
    const test = { calls: 0, options: null as null | PositionOptions, resolve: null as null | PositionCallback, reject: null as null | PositionErrorCallback };
    Object.defineProperty(window, "mapLocationTest", { value: test });
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition(ok: PositionCallback, fail: PositionErrorCallback, options: PositionOptions) {
      test.calls++;
      test.options = options;
      test.resolve = ok;
      test.reject = fail;
    } } });
  });
}
