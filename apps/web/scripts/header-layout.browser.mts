// HERO-7 header rows: at any one width the shared header places its links alike in English and Spanish. The
// rows follow the header's width and who is signed in, never the language (see "Header rows" in globals.css).
// Each page is opened once per language and then resized through a sweep of widths, phone to wide desktop; at
// every width both languages must give the same rows (and, in the narrow grid, the same columns), with every link
// whole inside the header and nothing wider than the page.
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
type Mode = "grid" | "line" | "row";
type Layout = {
  mode: Mode; height: number; content: number; brandTop: number; navTop: number;
  items: { text: string; top: number; left: number; height: number }[]; problems: string[]; scrollbar?: number;
  focus?: Focused[];
};
type Focused = { text: string; left: number; right: number; top: number; bottom: number; page: number; view: number; outline: string };

/** Tabs from the top of the page through the header: every stop in it, where it is and how its focus is drawn. */
async function focusPath(page: Page) {
  // Start just before the header (the skip link), the way a keyboard user arrives, whatever was focused before.
  await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector<HTMLElement>("header.site .brand")!.focus(); });
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest("header.site")), false, "the stop before the header is outside it");
  const stops: Focused[] = [];
  for (let press = 0; press < 20; press++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element?.closest("header.site")) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { text: element.textContent?.trim() || element.querySelector("img")?.alt || "", left: rect.left, right: rect.right,
        top: rect.top, bottom: rect.bottom, page: document.documentElement.clientWidth, view: window.innerHeight,
        outline: element.matches(":focus-visible") ? `${style.outlineStyle} ${style.outlineWidth}` : "none" };
    });
    if (stop) stops.push(stop);
    else if (stops.length) break;
  }
  return stops;
}

const WIDTHS = [
  ...Array.from({ length: (1480 - 320) / 4 + 1 }, (_, index) => 320 + index * 4),
  375, 390, 990, 1000, 1024, 1920, 2560,
].sort((a, b) => a - b);

/** Where the header puts things at the current width; `problems` lists anything clipped, hidden or overflowing. */
function readLayout(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("header.site")!;
    const nav = header.querySelector<HTMLElement>(":scope > nav")!;
    const brand = header.querySelector<HTMLElement>(".site-brand-row")!;
    const box = header.getBoundingClientRect();
    const style = getComputedStyle(header);
    const inner = { left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight) };
    const navStyle = getComputedStyle(nav);
    const brandBox = brand.getBoundingClientRect();
    const navBox = nav.getBoundingClientRect();
    const mode = navStyle.display === "grid" ? "grid" : Math.abs(navBox.top - brandBox.top) < 1 ? "row" : "line";
    const problems: string[] = [];
    const doc = document.documentElement;
    if (Math.max(doc.scrollWidth, document.body.scrollWidth) > doc.clientWidth) problems.push(`page overflow ${doc.scrollWidth} > ${doc.clientWidth}`);
    if (brandBox.left < inner.left - 0.5 || brandBox.right > inner.right + 0.5) problems.push("brand row outside the header");
    const shown = [...nav.children].filter((element) => getComputedStyle(element).display !== "none") as HTMLElement[];
    const items = shown.map((element) => {
      const control = element.matches("form") ? element.querySelector("button")! : element;
      const rect = control.getBoundingClientRect();
      const text = control.textContent ?? "";
      if (rect.left < inner.left - 0.5 || rect.right > inner.right + 0.5) problems.push(`"${text}" outside the header`);
      if (rect.height < 44 || rect.width < 1) problems.push(`"${text}" is ${rect.width}x${rect.height}`);
      if (control.scrollWidth > control.clientWidth + 1 || control.scrollHeight > control.clientHeight + 1) problems.push(`"${text}" is cropped`);
      return { text, top: Math.round(rect.top - box.top), left: Math.round(rect.left - box.left), height: Math.round(rect.height), rect };
    });
    // Nothing in the header runs into anything else, and the logo and both language buttons stay inside the page.
    const parts = [
      ...[header.querySelector<HTMLElement>(".brand")!, ...header.querySelectorAll<HTMLElement>(".language-options button")]
        .map((element) => ({ text: element.textContent || "logo", rect: element.getBoundingClientRect() })),
      ...items,
    ];
    for (const { text, rect } of parts.slice(0, 3)) {
      if (rect.left < -0.5 || rect.right > doc.clientWidth + 0.5) problems.push(`"${text}" outside the page`);
    }
    parts.forEach((a, index) => parts.slice(index + 1).forEach((b) => {
      const x = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const y = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (x > 0.5 && y > 0.5) problems.push(`"${a.text}" overlaps "${b.text}"`);
    }));
    return {
      mode, height: Math.round(box.height), content: Math.round(inner.right - inner.left),
      brandTop: Math.round(brandBox.top - box.top), navTop: Math.round(navBox.top - box.top),
      items: items.map(({ text, top, left, height }) => ({ text, top, left, height })), problems,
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
    layouts.set(width, { ...await readLayout(page), scrollbar: await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth),
      ...(focus.includes(width) ? { focus: await focusPath(page) } : {}) });
  }
  await context.close();
  return layouts;
}

// phone: the link columns at 320 px and at 390 px.
const CASES: { name: string; who: "guest" | "member" | "moderator"; path: string; links: number;
  wide: Mode; at1000: Mode; phone: [number, number] }[] = [
  // HERO-21: the landing guest's four links (with Publish) pair up on a phone and need 922 px beside the brand in Spanish.
  { name: "guest home", who: "guest", path: "/", links: 4, wide: "row", at1000: "line", phone: [2, 2] },
  { name: "guest sign-in page", who: "guest", path: "/login", links: 3, wide: "row", at1000: "row", phone: [3, 3] },
  { name: "member home", who: "member", path: "/", links: 6, wide: "row", at1000: "line", phone: [2, 3] },
  { name: "member map", who: "member", path: "/map", links: 6, wide: "row", at1000: "line", phone: [2, 3] },
  { name: "member settings", who: "member", path: "/settings", links: 6, wide: "row", at1000: "line", phone: [2, 3] },
  // Seven Spanish links never fit beside the brand within the landing's 1240 px, so the moderator keeps two rows there.
  { name: "moderator home", who: "moderator", path: "/", links: 7, wide: "line", at1000: "grid", phone: [2, 3] },
  { name: "moderator map", who: "moderator", path: "/map", links: 7, wide: "row", at1000: "line", phone: [2, 3] },
  { name: "moderator settings", who: "moderator", path: "/settings", links: 7, wide: "row", at1000: "line", phone: [2, 3] },
];

test("HERO-7: the shared header places English and Spanish alike at every width", { timeout: 600_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const accounts = { guest: null, member: await fx.account("header-member"), moderator: await fx.account("header-moderator", { moderator: true }) };
  for (const item of CASES) {
    const [english, spanish] = [await sweep(browser, accounts[item.who], item.path, "en"),
      await sweep(browser, accounts[item.who], item.path, "es-CR")];
    for (const width of WIDTHS) {
      const en = english.get(width)!, es = spanish.get(width)!;
      const where = `${item.name} at ${width}px`;
      assert.deepEqual([...en.problems, ...es.problems], [], where);
      assert.equal(en.items.length, item.links, `${where}: links`);
      assert.equal(es.items.length, item.links, `${where}: links`);
      assert.equal(es.mode, en.mode, `${where}: layout`);
      assert.equal(es.height, en.height, `${where}: header height`);
      assert.equal(es.navTop, en.navTop, `${where}: link row`);
      assert.deepEqual(es.items.map(({ top }) => top), en.items.map(({ top }) => top), `${where}: link rows`);
      if (en.mode === "grid") assert.deepEqual(es.items.map(({ left }) => left), en.items.map(({ left }) => left), `${where}: link columns`);
      // One line of links in the medium and wide layouts.
      if (en.mode !== "grid") assert.equal(new Set(en.items.map(({ top }) => top)).size, 1, `${where}: links on one line`);
    }
    assert.equal(english.get(1000)!.mode, item.at1000, `${item.name} at 1000px`);
    for (const width of [1920, 2560]) assert.equal(english.get(width)!.mode, item.wide, `${item.name} at ${width}px`);
    for (const width of [320, 390]) assert.equal(english.get(width)!.mode, "grid", `${item.name} at ${width}px`);
    // Phones: signed-in links in two columns at 320 px and three at 390 px; the sign-in page's three guest links share
    // one row, and the landing guest's four make two pairs.
    const columns = (layout: Layout) => new Set(layout.items.map(({ left }) => left)).size;
    assert.equal(columns(english.get(320)!), item.phone[0], `${item.name} columns at 320px`);
    assert.equal(columns(english.get(390)!), item.phone[1], `${item.name} columns at 390px`);
    // Every mode shows up in the sweep, so each is compared in both languages.
    const modes = new Set([...english.values()].map(({ mode }) => mode));
    assert.deepEqual([...modes].sort(), item.wide === "row" ? ["grid", "line", "row"] : ["grid", "line"], `${item.name} layouts`);
  }
});

// WCAG 1.4.4: at twice the text size (Accessibility's repro: es-CR member Settings at 390 px, "Configuración" ran into
// "Cerrar sesión") every label stays whole inside its own cell, the logo and both language buttons stay on the page,
// and Tab reaches every header control, fully in view, with its focus outline drawn. The layout still follows the
// width and the account alone; only the label heights may differ between the languages.
test("HERO-7: at twice the text size nothing in the header overlaps, is cut off or leaves the page, in both languages", { timeout: 600_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const accounts = { guest: null, member: await fx.account("header-big-member"), moderator: await fx.account("header-big-moderator", { moderator: true }) };
  const widths = [...Array.from({ length: (1480 - 320) / 8 + 1 }, (_, index) => 320 + index * 8), 390, 1000, 1920].sort((a, b) => a - b);
  for (const item of CASES) {
    const [english, spanish] = [
      await sweep(browser, accounts[item.who], item.path, "en", widths, 800, { doubleText: true, focus: [320, 390] }),
      await sweep(browser, accounts[item.who], item.path, "es-CR", widths, 800, { doubleText: true, focus: [320, 390] })];
    for (const width of widths) {
      const en = english.get(width)!, es = spanish.get(width)!;
      const where = `${item.name} at ${width}px, text 200%`;
      assert.deepEqual([...en.problems, ...es.problems], [], where);
      assert.equal(es.mode, en.mode, `${where}: layout`);
      const columns = (layout: Layout) => [...new Set(layout.items.map(({ left }) => left))];
      if (en.mode === "grid") assert.deepEqual(columns(es), columns(en), `${where}: link columns`);
      else assert.equal(new Set(es.items.map(({ top }) => top)).size, 1, `${where}: links on one line`);
    }
    for (const width of [320, 390]) {
      for (const [locale, layout] of [["en", english.get(width)!], ["es-CR", spanish.get(width)!]] as const) {
        const where = `${item.name} at ${width}px, text 200%, ${locale}`;
        const stops = layout.focus!;
        assert.equal(stops.length, 3 + item.links, `${where}: Tab reaches the logo, both languages and every link`);
        for (const stop of stops) {
          assert.ok(stop.left >= 0 && stop.right <= stop.page && stop.top >= 0 && stop.bottom <= stop.view, `${where}: "${stop.text}" in view when focused`);
          assert.match(stop.outline, /^solid [3-9]/, `${where}: "${stop.text}" shows its focus`);
        }
      }
    }
  }
});

// The page is 15 px narrower than the viewport that a media query reads. Around each member threshold (848 and
// 1222 px of header) the layout must follow the header's own width, in both languages alike.
test("HERO-7: with a classic scrollbar the rows follow the header's own width", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t, { scrollbars: true });
  const member = await fx.account("header-scrollbar");
  const widths = Array.from({ length: (1400 - 860) / 2 + 1 }, (_, index) => 860 + index * 2);
  const [english, spanish] = [await sweep(browser, member, "/settings", "en", widths, 400),
    await sweep(browser, member, "/settings", "es-CR", widths, 400)];
  for (const width of widths) {
    const en = english.get(width)!, es = spanish.get(width)!;
    const where = `member settings at ${width}px with a scrollbar`;
    assert.ok(en.scrollbar! >= 10 && es.scrollbar! >= 10, `${where}: the page shows a classic scrollbar`);
    assert.deepEqual([...en.problems, ...es.problems], [], where);
    assert.equal(en.mode, en.content >= 1222 ? "row" : en.content >= 848 ? "line" : "grid", `${where}: ${en.content}px of header`);
    assert.equal(es.mode, en.mode, `${where}: layout`);
    assert.deepEqual(es.items.map(({ top }) => top), en.items.map(({ top }) => top), `${where}: link rows`);
  }
});
