// Phone and tablet layout: no sideways scroll, and the fixed bottom navigation never covers the footer.
// Pages are opened twice at each width: as a touch phone (overlay scrollbars) and in a browser that shows a
// classic 15 px scrollbar, which takes room from the page while media queries still see the full width.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { launchTestBrowser, localUrl } from "./lib/browser-harness.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const WIDTHS = [320, 360, 375, 390, 414, 768];
const MODES = ["touch", "classic"] as const;

async function openPage(browser: Browser, width: number, mode: (typeof MODES)[number], locale: "en" | "es-CR", app: string) {
  const viewport = { width, height: 844 };
  const context = await browser.newContext(mode === "touch"
    ? { viewport, locale: "en-US", isMobile: true, hasTouch: true } : { viewport, locale: "en-US" });
  await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  // The maps come from the suites' fake Google script: with the real one every map page waited on Google's own
  // servers, and "networkidle" timed out on the homepage when they were slow (CI run 47842487060).
  await fakeGoogle(page);
  return page;
}

// Ready to measure: the page has loaded, its fonts are in, no map is still loading (the shared map frame says
// aria-busy while it does), and two samples of the page's scroll size taken 10 animation frames apart are equal.
async function ready(page: Page) {
  await page.waitForFunction(async () => {
    await document.fonts.ready;
    if (document.querySelector('[data-surf-map][aria-busy="true"]')) return false;
    const size = () => `${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight}`;
    const before = size();
    for (let frame = 0; frame < 10; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
    return size() === before;
  });
}

// Every element that sticks out past the right edge of what the visitor can see, and the page's own widths.
async function overflow(page: Page) {
  return page.evaluate(() => {
    const client = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll("body *")].flatMap((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (box.width === 0 || style.position === "fixed" || style.visibility === "hidden") return [];
      return box.right > client + 0.5 || box.left < -0.5 ? [`${element.tagName.toLowerCase()}.${element.className} ${Math.round(box.left)}..${Math.round(box.right)}`] : [];
    }).slice(0, 6);
    return { client, document: document.documentElement.scrollWidth, body: document.body.scrollWidth, wide };
  });
}

// A failure is noted and the run goes on, so one run lists every page and width that is wrong.
const problems: string[] = [];

async function assertFits(page: Page, label: string) {
  const found = await overflow(page);
  if (Math.max(found.document, found.body) > found.client || found.wide.length > 0) problems.push(`${label}: sideways overflow ${JSON.stringify(found)}`);
}

// With the page scrolled to the end, each footer link is the thing under its own centre and a click would land on it.
async function assertFooterReachable(page: Page, label: string) {
  const links = page.locator("footer.site-footer a");
  await links.first().waitFor();
  const count = await links.count();
  if (count < 2) problems.push(`${label}: the footer has ${count} link(s), expected Privacy and Instagram`);
  for (let index = 0; index < count; index += 1) {
    const link = links.nth(index);
    const name = `${label}, footer link ${index + 1}`;
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await link.scrollIntoViewIfNeeded();
    const hit = await link.evaluate((anchor) => {
      const box = anchor.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { covered: top !== anchor && !anchor.contains(top), by: top ? `${top.tagName.toLowerCase()}.${top.className}` : null };
    });
    if (hit.covered) { problems.push(`${name} is covered by ${hit.by}`); continue; }
    const size = await link.boundingBox();
    if (!size || size.height < 44 || size.width < 44) problems.push(`${name} is ${size?.width}x${size?.height}, under 44 px`);
    // Keyboard focus scrolls the link clear of the fixed bar, not just the end of the page.
    await page.evaluate(() => window.scrollTo(0, 0));
    await link.focus();
    const clear = await link.evaluate((anchor) => {
      const bar = document.querySelector(".site-nav-phone");
      if (!bar || getComputedStyle(bar).position !== "fixed" || !bar.checkVisibility()) return true;
      return anchor.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 0.5;
    });
    if (!clear) problems.push(`${name}: focus leaves it under the bottom navigation`);
    await link.click({ trial: true, timeout: 3_000 }).catch((error: Error) => problems.push(`${name} cannot be clicked (${error.message.split("\n")[0]})`));
  }
}

test("HERO-2: every page fits a phone and a tablet and keeps its footer link clear of the bottom navigation", { timeout: 240_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browsers = { touch: await launchTestBrowser(t), classic: await launchTestBrowser(t, { scrollbars: true }) };
  const owner = await fx.account("mobile-layout");
  t.after(() => fx.cleanup(owner));
  const username = `layout${Math.random().toString(36).slice(2, 12)}`;
  await fx.published(owner, { kind: "photo", beach: "uvita", capturedOn: "2025-12-04", caption: "Synthetic layout photo" });
  const clip = await fx.published(owner, { kind: "clip", beach: "uvita", capturedOn: "2025-12-04", caption: "Synthetic layout clip" });
  fx.sql("update public.profiles set username = :'name', bio = 'Synthetic profile for layout checks' where id = :'id';", { id: owner.id, name: username });

  const pages = [
    ["landing", "/"],
    ["gallery search", "/gallery"],
    ["gallery results", "/gallery?beach=uvita&date=2025-12-04"],
    ["media detail", `/media/${clip.id}`],
    ["map", "/map"],
    ["map with a beach", "/map?beach=uvita"],
    ["profile", `/u/${username}`],
    ["privacy", "/privacy"],
    ["sign in", "/login"],
  ] as const;
  for (const locale of ["en", "es-CR"] as const) {
    for (const mode of MODES) {
      for (const width of WIDTHS) {
        const page = await openPage(browsers[mode], width, mode, locale, app);
        for (const [name, path] of pages) {
          const label = `${name} at ${width}px (${mode}, ${locale})`;
          await page.goto(app + path);
          await ready(page);
          await assertFits(page, label);
          await assertFooterReachable(page, label);
        }
        await page.context().close();
      }
    }
  }
  assert.deepEqual(problems, []);
});
