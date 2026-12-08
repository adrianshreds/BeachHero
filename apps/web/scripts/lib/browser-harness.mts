import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { loopbackOrigin } from "./integration-url-policy.mts";
import { chromium, type Browser, type Locator, type Page } from "playwright";

export function localUrl(envName: string) {
  const value = process.env[envName];
  assert.ok(value, `${envName} is required`);
  return loopbackOrigin(value, envName);
}

// `scrollbars` keeps the classic 15 px scrollbar that headless Chromium hides by default, as a desktop window
// or an Android browser shows it: the page then has less room than the viewport that media queries see.
export async function launchTestBrowser(t: TestContext, { scrollbars = false } = {}) {
  // The browser gets the test process's environment without anything secret-looking in it.
  const browserEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/(SECRET|PASSWORD|TOKEN|_KEY|DB_URL|DATABASE_URL)/i.test(name)));
  const browser = await chromium.launch({ channel: "chromium", args: ["--lang=en-US"], env: browserEnv,
    ...(scrollbars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {}) });
  t.after(() => browser.close());
  return browser;
}

export async function newMobilePage(browser: Browser, viewport: { width: number; height: number }) {
  const page = await browser.newPage({ viewport, locale: "en-US", isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8_000);
  return page;
}

export function searchForm(page: Page) {
  const form = page.getByRole("search", { name: "Find media by beach and date" });
  return {
    beach: form.getByRole("combobox", { name: "Beach", exact: true }),
    date: form.getByLabel("Date", { exact: true }),
    submit: form.getByRole("button", { name: "Find footage", exact: true }),
  };
}

export async function assertNoOverflow(page: Page) {
  const layout = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert.equal(layout.viewport, page.viewportSize()?.width, `Wrong layout viewport on ${page.url()}`);
  assert.ok(
    Math.max(layout.document, layout.body) <= layout.viewport,
    `Horizontal overflow on ${page.url()}: ${JSON.stringify(layout)}`,
  );
}

// A guest sees a header Sign in: the root header's link, or the guest shell's account link (HERO-21: its menu's
// fourth tab is Publish, no longer a second Sign in).
export async function assertGuest(page: Page) {
  const nav = page.getByRole("navigation", { name: "Main" });
  await page.getByRole("link", { name: /^(Sign in|BeachHero account sign in)$/ }).first().waitFor();
  assert.equal(await nav.getByRole("link", { name: /^(Publish a capture|My uploads|Settings|Reports)$/ }).count(), 0);
}

export async function assertDecodedFixturePhoto(photo: Locator) {
  await photo.waitFor();
  assert.deepEqual(await photo.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }), [320, 180]);
}
