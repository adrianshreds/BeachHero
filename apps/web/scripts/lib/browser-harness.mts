import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { chromium, type Browser, type Locator, type Page } from "playwright";

export function localUrl(envName: string) {
  const value = process.env[envName];
  assert.ok(value, `${envName} is required`);
  const url = new URL(value);
  assert.ok(
    url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
    `${envName} must point to a local HTTP test service`,
  );
  return url.origin;
}

export async function launchTestBrowser(t: TestContext) {
  const browserEnv = { ...process.env };
  delete browserEnv.SUPABASE_SERVICE_ROLE_KEY;
  delete browserEnv.SUPABASE_MEDIA_READER_EMAIL;
  delete browserEnv.SUPABASE_MEDIA_READER_PASSWORD;
  delete browserEnv.SUPABASE_DB_URL;
  delete browserEnv.BEACHHERO_AUTH_DB_URL;
  delete browserEnv.BEACHHERO_LOCAL_JWT_SECRET;
  delete browserEnv.BEACHHERO_READER_CLIENT_SECRET;
  delete browserEnv.BETTER_AUTH_SECRET;
  const browser = await chromium.launch({ channel: "chromium", args: ["--lang=en-US"], env: browserEnv });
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

export async function assertGuest(page: Page) {
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "Photographer sign in" }).waitFor();
  assert.equal(await nav.getByRole("link", { name: /^(Upload|My uploads|Settings|Reports)$/ }).count(), 0);
}

export async function assertDecodedFixturePhoto(photo: Locator) {
  await photo.waitFor();
  assert.deepEqual(await photo.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }), [320, 180]);
}
