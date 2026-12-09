// The responsive Coastal navigation's layout (design 06, Standard density), swept through the widths. Phones
// (< 700 px): a compact header row (logo, language, account) and the labelled bar fixed to the bottom. From 700 px:
// one sticky row, logo | Footage, Beaches, Publish | language, account. At every width English and Spanish give the
// same structure (layout, rows, header height), with every control whole, at least 44 px, inside the page and clear of
// the others. At twice the text size nothing overlaps, is cut off or leaves the page, and Tab reaches every control in
// view with its focus drawn. With a classic scrollbar (the page 15 px narrower than the media query's viewport) the
// one row still fits around 700 px.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

type Locale = "en" | "es-CR";
type Mode = "phone" | "row";
type Control = { name: string; top: number; left: number; right: number; bottom: number; height: number };
type Layout = {
  mode: Mode; height: number; rows: number; bar: number; controls: Control[]; problems: string[]; scrollbar: number; focus?: Focused[];
};
type Focused = { name: string; left: number; right: number; top: number; bottom: number; page: number; view: number; outline: string; covered: boolean };

/** Tabs from Skip through the header and the phone bar: every stop, where it is and how its focus is drawn. */
async function focusPath(page: Page) {
  // Start on Skip, the first stop of every page, the way a keyboard user arrives.
  await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector<HTMLElement>(".site-skip")!.focus(); });
  const stops: Focused[] = [];
  for (let press = 0; press < 20; press++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element?.closest("header.site-top")) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { name: element.getAttribute("aria-label") || element.textContent?.trim() || element.querySelector("img")?.alt || "",
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, page: document.documentElement.clientWidth, view: window.innerHeight,
        outline: element.matches(":focus-visible") ? `${style.outlineStyle} ${style.outlineWidth}` : "none", covered: !element.contains(hit) };
    });
    if (stop) stops.push(stop);
    else break;
  }
  return stops;
}

const WIDTHS = [
  ...Array.from({ length: (1480 - 320) / 4 + 1 }, (_, index) => 320 + index * 4),
  375, 390, 699, 701, 1099, 1100, 1920, 2560,
].sort((a, b) => a - b);

/** Where the navigation puts things at the current width; `problems` lists anything clipped, small, overlapping or overflowing. */
function readLayout(page: Page): Promise<Omit<Layout, "scrollbar" | "focus">> {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("header.site-top")!;
    const visible = (element: Element) => element.checkVisibility({ visibilityProperty: true } as never);
    const bar = document.querySelector<HTMLElement>(".site-nav-phone")!;
    const phone = visible(bar);
    const named = (element: HTMLElement) => {
      if (element.getAttribute("aria-label")) return element.getAttribute("aria-label")!;
      const copy = element.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[aria-hidden='true']").forEach((hidden) => hidden.remove());
      return copy.textContent?.trim() || copy.querySelector("img")?.alt || "";
    };
    const elements = [...header.querySelectorAll<HTMLElement>("a, button")].filter((element) => visible(element) && !element.closest("[hidden]"));
    const doc = document.documentElement;
    const problems: string[] = [];
    if (Math.max(doc.scrollWidth, document.body.scrollWidth) > doc.clientWidth) problems.push(`page overflow ${doc.scrollWidth} > ${doc.clientWidth}`);
    const box = header.getBoundingClientRect();
    const parts = elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const name = named(element);
      if (rect.width < 44 || rect.height < 44) problems.push(`"${name}" is ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}`);
      if (rect.left < -0.5 || rect.right > doc.clientWidth + 0.5) problems.push(`"${name}" outside the page`);
      if (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1) problems.push(`"${name}" is cropped`);
      // Labels inside a control (Publish's disc and label, a bar tab's icon and label) stay inside it.
      for (const label of element.querySelectorAll<HTMLElement>(".site-nav-label, .site-account-text, .lname, .lcode")) {
        if (!visible(label) || getComputedStyle(label).clipPath !== "none") continue;
        const inner = label.getBoundingClientRect();
        if (inner.left < rect.left - 0.5 || inner.right > rect.right + 0.5 || inner.top < rect.top - 0.5 || inner.bottom > rect.bottom + 0.5) problems.push(`"${name}" label spills out`);
      }
      return { element, name, rect };
    });
    parts.forEach((a, index) => parts.slice(index + 1).forEach((b) => {
      const x = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const y = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (x > 0.5 && y > 0.5) problems.push(`"${a.name}" overlaps "${b.name}"`);
    }));
    const top = parts.filter(({ element }) => !bar.contains(element));
    // Rows: controls whose boxes share a horizontal line are on one row.
    let rows = 0, line = -Infinity;
    for (const { rect } of [...top].sort((a, b) => a.rect.top - b.rect.top)) {
      if (rect.top >= line) { rows++; line = rect.bottom; } else line = Math.min(line, rect.bottom);
    }
    return {
      mode: phone ? "phone" : "row", height: Math.round(box.height), rows, bar: phone ? Math.round(bar.getBoundingClientRect().height) : 0, problems,
      controls: parts.map(({ name, rect }) => ({ name, top: Math.round(rect.top - box.top), left: Math.round(rect.left), right: Math.round(rect.right),
        bottom: Math.round(rect.bottom), height: Math.round(rect.height) })),
    };
  });
}

/** Twice the text size, as a browser's text-size setting gives (the root font size, here 32 px instead of 16). */
const DOUBLE_TEXT = () => { document.documentElement.style.fontSize = "32px"; };

async function sweep(browser: Browser, account: Account | null, path: string, locale: Locale, widths = WIDTHS, height = 800,
  { doubleText = false, focus = [] as number[] } = {}) {
  const context = account ? await fx.signedInContext(browser, account) : await browser.newContext();
  await context.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
  const page = await context.newPage();
  await fakeGoogle(page);
  await page.setViewportSize({ width: 1280, height });
  await page.goto(fx.origin + path);
  assert.equal(await page.evaluate(() => document.documentElement.lang), locale);
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.fonts.check("650 14px Geist")), "Geist must be loaded before measuring");
  if (doubleText) await page.evaluate(DOUBLE_TEXT);
  const layouts = new Map<number, Layout>();
  for (const width of widths) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction((wide) => matchMedia("(min-width: 700px)").matches === wide, width >= 700);
    layouts.set(width, { ...await readLayout(page), scrollbar: await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth),
      ...(focus.includes(width) ? { focus: await focusPath(page) } : {}) });
  }
  await context.close();
  return layouts;
}

// Controls shown: logo, two language buttons, Sign in or Account, then Footage, Beaches, Publish (and Home on phones).
const CASES: { name: string; who: "guest" | "member" | "moderator"; path: string }[] = [
  { name: "guest home", who: "guest", path: "/" },
  { name: "guest sign-in page", who: "guest", path: "/login?next=%2Fupload" },
  { name: "guest filtered gallery", who: "guest", path: "/gallery?beach=pavones&date=2025-12-04" },
  { name: "member home", who: "member", path: "/" },
  { name: "member map", who: "member", path: "/map" },
  { name: "member settings", who: "member", path: "/settings" },
  { name: "moderator home", who: "moderator", path: "/" },
  { name: "moderator reports", who: "moderator", path: "/mod" },
];

test("the navigation places English and Spanish alike at every width: phone bar below 700 px, one row from 700 px", { timeout: 900_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const accounts = { guest: null, member: await fx.account("header-member"), moderator: await fx.account("header-moderator", { moderator: true }) };
  for (const item of CASES) {
    const [english, spanish] = [await sweep(browser, accounts[item.who], item.path, "en"),
      await sweep(browser, accounts[item.who], item.path, "es-CR")];
    for (const width of WIDTHS) {
      const en = english.get(width)!, es = spanish.get(width)!;
      const where = `${item.name} at ${width}px`;
      assert.deepEqual([...en.problems, ...es.problems], [], where);
      assert.equal(en.mode, width >= 700 ? "row" : "phone", `${where}: layout follows the 700 px breakpoint`);
      assert.equal(es.mode, en.mode, `${where}: layout`);
      assert.equal(en.controls.length, width >= 700 ? 7 : 8, `${where}: controls`);
      assert.equal(es.controls.length, en.controls.length, `${where}: controls`);
      assert.equal(en.rows, 1, `${where}: one header row (${JSON.stringify(en.controls)})`);
      assert.equal(es.rows, 1, `${where}: one header row in Spanish (${JSON.stringify(es.controls)})`);
      assert.equal(es.height, en.height, `${where}: header height`);
      const rowTops = (layout: Layout) => layout.controls.filter(({ top }) => top < layout.height).map(({ top }) => top);
      assert.deepEqual(rowTops(es), rowTops(en), `${where}: header row`);
      assert.ok(en.height <= 72, `${where}: compact header (${en.height}px)`);
      // Below 340 px a long Spanish label (Fotos y videos) may take a second line in the bar, as designed.
      if (en.mode === "phone" && width >= 340) assert.equal(es.bar, en.bar, `${where}: bar height`);
    }
  }
});

// WCAG 1.4.4 and 2.4.7: twice the text size. The layout may grow taller and wrap, but nothing overlaps, is cut off or
// leaves the page, and Tab reaches every control in view (not under the fixed bar) with its focus outline drawn.
test("at twice the text size nothing overlaps, is cut off or leaves the page, and every stop shows in view, in both languages", { timeout: 900_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const accounts = { guest: null, member: await fx.account("header-big-member"), moderator: await fx.account("header-big-moderator", { moderator: true }) };
  const widths = [...Array.from({ length: (1480 - 320) / 16 + 1 }, (_, index) => 320 + index * 16), 390, 699, 700, 1920].sort((a, b) => a - b);
  const focus = [320, 390, 700, 1280];
  for (const item of CASES.filter(({ name }) => /home|settings|reports/.test(name))) {
    for (const locale of ["en", "es-CR"] as Locale[]) {
      const layouts = await sweep(browser, accounts[item.who], item.path, locale, widths, 800, { doubleText: true, focus });
      for (const width of widths) {
        const layout = layouts.get(width)!;
        assert.deepEqual(layout.problems, [], `${item.name} ${locale} at ${width}px, text 200%`);
      }
      for (const width of focus) {
        const where = `${item.name} ${locale} at ${width}px, text 200%`;
        const stops = layouts.get(width)!.focus!;
        assert.equal(stops.length, width >= 700 ? 7 : 8, `${where}: Tab reaches the logo, both languages, the account and every destination`);
        for (const stop of stops) {
          assert.ok(stop.left >= 0 && stop.right <= stop.page && stop.top >= 0 && stop.bottom <= stop.view, `${where}: "${stop.name}" in view when focused`);
          assert.equal(stop.covered, false, `${where}: "${stop.name}" not covered when focused`);
          assert.match(stop.outline, /^solid [3-9]/, `${where}: "${stop.name}" shows its focus`);
        }
      }
    }
  }
});

// The page is 15 px narrower than the viewport a media query reads: around 700 px the one row must still fit the
// smaller page, in both languages, for a guest and a member.
test("with a classic scrollbar the one row still fits just above 700 px", { timeout: 300_000 }, async (t) => {
  const browser = await launchTestBrowser(t, { scrollbars: true });
  const member = await fx.account("header-scrollbar");
  const widths = Array.from({ length: (800 - 680) / 2 + 1 }, (_, index) => 680 + index * 2);
  for (const [account, path] of [[null, "/gallery"], [member, "/settings"]] as const) {
    const [english, spanish] = [await sweep(browser, account, path, "en", widths, 400), await sweep(browser, account, path, "es-CR", widths, 400)];
    for (const width of widths) {
      const en = english.get(width)!, es = spanish.get(width)!;
      const where = `${account ? "member" : "guest"} ${path} at ${width}px with a scrollbar`;
      assert.ok(en.scrollbar >= 10 && es.scrollbar >= 10, `${where}: the page shows a classic scrollbar`);
      assert.deepEqual([...en.problems, ...es.problems], [], where);
      assert.equal(en.mode, width >= 700 ? "row" : "phone", `${where}: layout`);
      assert.equal(es.mode, en.mode, `${where}: layout`);
      assert.equal(en.rows, 1, `${where}: one row`);
      assert.equal(es.rows, 1, `${where}: one row in Spanish`);
    }
  }
});
