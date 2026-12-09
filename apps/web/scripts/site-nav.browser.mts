// Responsive Coastal navigation (design 06, Standard density, Beaches / Playas): one site navigation on every page.
// Phones (< 700 px) get a compact header and a labelled bar fixed to the bottom; from 700 px one sticky row.
// Checked here, in English and Costa Rican Spanish, for a guest, a member and a moderator: one exposed navigation,
// one Publish, one guest sign-in door, one current marker, 44 px targets, the keyboard order, the same-page Skip,
// the Account disclosure (Escape, short landscape screens), guest Publish through the local sign-in to Upload,
// sign-out as the existing POST, clearance of the footer, upload actions and media, and the language switch, and
// the signed-in viewer's own profile photo in the Account button (person icon otherwise).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright";
import sharp from "sharp";
import { mailLink, requestLink, typeCode } from "./lib/browser-email-auth.mts";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";
import { translations } from "../src/lib/i18n/messages.ts";

type Locale = "en" | "es-CR";
type Who = "guest" | "member" | "moderator";
const LOCALES: Locale[] = ["en", "es-CR"];

let fx: BrowserStack;
const closers: (() => unknown)[] = [];
let browser: Browser;
let accounts: Record<Who, Account | null>;
let photoId: string;
let clipId: string;

before(async () => { fx = await startBrowserStack(); });
after(async () => { for (const close of closers.splice(0)) await close(); await fx?.stop(); });

async function ensure() {
  // One browser for the whole file, closed in after().
  browser ??= await launchTestBrowser({ after: (close: () => unknown) => closers.push(close) } as never);
  if (!accounts) {
    const member = await fx.account("nav-member");
    accounts = { guest: null, member, moderator: await fx.account("nav-moderator", { moderator: true }) };
    photoId = (await fx.published(member, { kind: "photo" })).id;
    clipId = (await fx.published(member, { kind: "clip" })).id;
  }
}

async function context(who: Who | Account, locale: Locale, options: Parameters<Browser["newContext"]>[0] = {}): Promise<BrowserContext> {
  const account = typeof who === "string" ? accounts[who] : who;
  const made = account ? await fx.signedInContext(browser, account, options) : await browser.newContext(options);
  await made.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
  return made;
}

async function open(who: Who | Account, locale: Locale, path: string, viewport: { width: number; height: number }, options = {}) {
  const made = await context(who, locale, { viewport, ...options });
  const page = await made.newPage();
  page.setDefaultTimeout(10_000);
  await fakeGoogle(page);
  await page.goto(fx.origin + path);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

const MAIN = (locale: Locale) => translations(locale)("mainNav");

type Snapshot = {
  navs: number; header: { height: number; position: string; bottom: number };
  current: { text: string; value: string }[]; publish: { href: string; describedBy: string }[];
  loginLinks: { name: string; href: string }[]; controls: { name: string; top: number; bottom: number; left: number; right: number; width: number; height: number }[];
  problems: string[]; bar: { position: string; top: number; bottom: number; height: number; items: number } | null; view: { width: number; height: number };
};

/** Everything the chrome shows at this size: what is exposed, current, where, and anything clipped or overlapping. */
function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("header.site-top")!;
    const visible = (element: Element) => element.checkVisibility({ visibilityProperty: true } as never);
    const name = (element: HTMLElement) => {
      if (element.getAttribute("aria-label")) return element.getAttribute("aria-label")!.trim();
      const copy = element.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[aria-hidden='true']").forEach((hidden) => hidden.remove());
      return (copy.textContent?.trim() || copy.querySelector("img")?.alt || "").trim();
    };
    const controls = [...header.querySelectorAll<HTMLElement>("a, button")].filter((element) => visible(element) && !element.closest("[hidden]"));
    const problems: string[] = [];
    const doc = document.documentElement;
    if (Math.max(doc.scrollWidth, document.body.scrollWidth) > doc.clientWidth) problems.push(`page overflow ${doc.scrollWidth} > ${doc.clientWidth}`);
    const boxes = controls.map((element) => {
      const rect = element.getBoundingClientRect();
      const label = name(element);
      if (rect.width < 44 || rect.height < 44) problems.push(`"${label}" is ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}`);
      if (rect.left < -0.5 || rect.right > doc.clientWidth + 0.5) problems.push(`"${label}" leaves the page`);
      if (element.scrollWidth > element.clientWidth + 1) problems.push(`"${label}" is cropped`);
      return { element, name: label, rect };
    });
    boxes.forEach((a, index) => boxes.slice(index + 1).forEach((b) => {
      if (a.element.contains(b.element) || b.element.contains(a.element)) return;
      const x = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const y = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (x > 0.5 && y > 0.5) problems.push(`"${a.name}" overlaps "${b.name}"`);
    }));
    const barElement = document.querySelector<HTMLElement>(".site-nav-phone");
    const bar = barElement && visible(barElement) ? barElement : null;
    const box = header.getBoundingClientRect();
    return {
      navs: [...document.querySelectorAll("nav")].filter(visible).filter((nav) => nav.getAttribute("aria-label") === document.querySelector(".site-nav")!.getAttribute("aria-label")).length,
      header: { height: box.height, position: getComputedStyle(header).position, bottom: box.bottom },
      current: controls.filter((element) => element.hasAttribute("aria-current")).map((element) => ({ text: name(element), value: element.getAttribute("aria-current")! })),
      publish: controls.filter((element) => element.matches(".site-nav-publish")).map((element) => ({ href: element.getAttribute("href")!, describedBy: element.getAttribute("aria-describedby") ? document.getElementById(element.getAttribute("aria-describedby")!)?.textContent ?? "missing" : "" })),
      loginLinks: controls.filter((element) => element.getAttribute("href")?.startsWith("/login")).map((element) => ({ name: name(element), href: element.getAttribute("href")! })),
      controls: boxes.map(({ name: label, rect }) => ({ name: label, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height })),
      problems,
      bar: bar ? (() => { const rect = bar.getBoundingClientRect(); return { position: getComputedStyle(bar).position, top: rect.top, bottom: rect.bottom, height: rect.height, items: bar.querySelectorAll("a").length }; })() : null,
      view: { width: doc.clientWidth, height: window.innerHeight },
    };
  });
}

const next = (href: string) => new URL(href, "https://x.invalid").searchParams.get("next");

const PAGES: Record<Who, { path: string; current: string | null; kind?: string; signInNext?: string }[]> = {
  guest: [
    { path: "/", current: "home", signInNext: "/gallery" },
    { path: "/gallery?beach=pavones&date=2025-12-04", current: "footage", signInNext: "/gallery?beach=pavones&date=2025-12-04" },
    { path: "/map", current: "beaches", signInNext: "/map" },
    { path: "/media/:photo", current: "footage", kind: "location", signInNext: "/media/:photo" },
    { path: "/login?next=%2Fupload", current: "signIn", signInNext: "/upload" },
    { path: "/privacy", current: null, signInNext: "/privacy" },
  ],
  member: [
    { path: "/", current: "home" }, { path: "/gallery", current: "footage" }, { path: "/map", current: "beaches" },
    { path: "/media/:photo", current: "footage", kind: "location" }, { path: "/upload", current: "publish" },
    { path: "/me", current: "account" }, { path: "/settings", current: "account" },
  ],
  moderator: [
    { path: "/", current: "home" }, { path: "/gallery", current: "footage" }, { path: "/upload", current: "publish" },
    { path: "/mod", current: "account" }, { path: "/settings", current: "account" },
  ],
};
const WIDTHS = [320, 390, 699, 700, 820, 1099, 1100, 1280];

test("one navigation, one Publish, one sign-in door and one current place at every size, in both languages", { timeout: 900_000 }, async () => {
  await ensure();
  for (const who of ["guest", "member", "moderator"] as Who[]) {
    for (const locale of LOCALES) {
      const tr = translations(locale);
      for (const item of PAGES[who]) {
        const path = item.path.replace(":photo", photoId);
        const page = await open(who, locale, path, { width: 1280, height: 800 });
        assert.equal(await page.evaluate(() => document.documentElement.lang), locale);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 800 });
          await page.waitForFunction((wide) => matchMedia("(min-width: 700px)").matches === wide, width >= 700);
          await page.waitForTimeout(30);
          const where = `${who} ${locale} ${path} at ${width}px`;
          const shot = await snapshot(page);
          assert.deepEqual(shot.problems, [], where);
          assert.equal(shot.navs, 1, `${where}: one exposed navigation`);
          assert.equal(await page.getByRole("navigation", { name: MAIN(locale), exact: true }).count(), 1, `${where}: one navigation landmark`);
          assert.equal(shot.publish.length, 1, `${where}: one Publish`);
          if (who === "guest") {
            assert.equal(next(shot.publish[0].href), "/upload", `${where}: guest Publish signs in, then Upload`);
            assert.equal(shot.publish[0].describedBy, tr("publishSignInHint"), `${where}: guest Publish says so`);
            assert.equal(shot.loginLinks.length, 2, `${where}: Publish and one sign-in door lead to sign-in`);
            const door = shot.loginLinks.find(({ name }) => name === tr("accountSignIn"));
            assert.ok(door, `${where}: the sign-in door is named`);
            assert.equal(next(door.href), item.signInNext!.replace(":photo", photoId), `${where}: sign-in returns here`);
          } else {
            assert.equal(shot.publish[0].href, "/upload", `${where}: Publish`);
            assert.equal(shot.loginLinks.length, 0, `${where}: no sign-in door when signed in`);
            assert.ok(shot.controls.some(({ name }) => name === tr("accountMenu")), `${where}: Account menu`);
          }
          // Exactly one meaningful current place (none on pages outside the navigation, such as Privacy).
          const wide = width >= 700;
          const expected = item.current === null ? null : {
            home: wide ? "BeachHero" : tr("home"), footage: tr("footage"), beaches: tr("beaches"), publish: tr("publish"),
            account: tr("accountMenu"), signIn: tr("accountSignIn"),
          }[item.current]!;
          assert.deepEqual(shot.current, expected === null ? [] : [{ text: expected, value: item.kind ?? "page" }], `${where}: current place`);
          if (wide) {
            assert.equal(shot.bar, null, `${where}: no phone bar`);
            assert.equal(shot.header.position, "sticky", `${where}: sticky top bar`);
            assert.ok(shot.header.height <= 73, `${where}: one row (${shot.header.height}px)`);
            for (const control of shot.controls) assert.ok(control.top >= 0 && control.bottom <= shot.header.bottom, `${where}: "${control.name}" in the row`);
          } else {
            assert.ok(shot.bar, `${where}: phone bar`);
            assert.equal(shot.bar.position, "fixed", `${where}: bar fixed`);
            assert.equal(Math.round(shot.bar.bottom), shot.view.height, `${where}: bar at the bottom`);
            assert.equal(shot.bar.items, 4, `${where}: Home, Footage, Beaches, Publish`);
            // Standard 72 px; below 340 px a long label (Fotos y videos) may wrap to a second line, as designed.
            assert.ok(shot.bar.height >= 72 && shot.bar.height <= (width < 340 ? 92 : 74), `${where}: Standard bar height (${shot.bar.height})`);
            const row = shot.controls.filter(({ bottom }) => bottom <= shot.bar!.top);
            const tops = row.map(({ top: y }) => y);
            assert.ok(Math.max(...tops) - Math.min(...tops) < 24, `${where}: one compact header row ${JSON.stringify(row)}`);
            assert.ok(shot.header.height <= 72, `${where}: compact header (${shot.header.height}px)`);
          }
        }
        await page.context().close();
      }
    }
  }
});

/** The accessible names of the stops Tab visits from the top of the page to the first one past the header. */
async function tabStops(page: Page, count: number, key = "Tab") {
  const names: string[] = [];
  for (let index = 0; index < count; index++) {
    await page.keyboard.press(key);
    names.push(await page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      if (element.id === "main-content") return "#main";
      if (!element.closest("header, .site-skip") && !element.matches(".site-skip")) return "page";
      if (element.getAttribute("aria-label")) return element.getAttribute("aria-label")!.trim();
      const copy = element.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[aria-hidden='true']").forEach((hidden) => hidden.remove());
      return (copy.textContent?.trim() || copy.querySelector("img")?.alt || "").trim();
    }));
  }
  return names;
}

test("Tab follows what is seen: phone header, then the bottom destinations, then the page; wide: one row", { timeout: 240_000 }, async () => {
  await ensure();
  for (const [who, locale] of [["member", "es-CR"], ["guest", "en"], ["moderator", "en"]] as [Who, Locale][]) {
    const tr = translations(locale);
    const account = who === "guest" ? tr("accountSignIn") : tr("accountMenu");
    const phone = [tr("skip"), "BeachHero", "English", "Español", account, tr("home"), tr("footage"), tr("beaches"), tr("publish"), "page"];
    const wide = [tr("skip"), "BeachHero", tr("footage"), tr("beaches"), tr("publish"), "English", "Español", account, "page"];
    for (const [size, order] of [[{ width: 320, height: 568 }, phone], [{ width: 390, height: 844 }, phone], [{ width: 740, height: 600 }, wide], [{ width: 1280, height: 800 }, wide]] as const) {
      const page = await open(who, locale, "/gallery?beach=pavones&date=2025-12-04", size);
      const where = `${who} ${locale} at ${size.width}px`;
      // The language buttons are named by their full name at every width (a short code shows on narrow widths).
      assert.deepEqual(await tabStops(page, order.length), order, `${where}: Tab`);
      // Shift+Tab walks back the same way.
      assert.deepEqual(await tabStops(page, order.length - 1, "Shift+Tab"), [...order].reverse().slice(1), `${where}: Shift+Tab`);
      assert.equal(await page.evaluate(() => document.querySelectorAll("[tabindex]:not([tabindex='-1']):not([tabindex='0'])").length), 0, `${where}: no positive tabindex`);
      await page.context().close();
    }
  }
  // Crossing 700 px with a destination focused keeps focus on the same destination (the phone's Home on the logo).
  const page = await open("member", "en", "/map", { width: 390, height: 844 });
  await page.locator(".site-nav-phone .site-nav-footage").focus();
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForFunction(() => document.activeElement?.matches(".site-nav-wide .site-nav-footage"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.activeElement?.matches(".site-nav-phone .site-nav-footage"));
  await page.locator(".site-nav-phone .site-nav-home").focus();
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForFunction(() => document.activeElement?.matches(".site-brand"));
  await page.context().close();
});

test("Skip leaves a filtered Gallery where it is and moves focus to its content, in both languages", { timeout: 120_000 }, async () => {
  await ensure();
  const path = "/gallery?beach=pavones&date=2025-12-04";
  for (const locale of LOCALES) {
    for (const [who, size] of [["member", { width: 320, height: 568 }], ["member", { width: 820, height: 568 }], ["guest", { width: 390, height: 844 }]] as [Who, { width: number; height: number }][]) {
      const page = await open(who, locale, path, size);
      const heading = await page.getByRole("heading", { level: 1 }).textContent();
      await page.keyboard.press("Tab");
      const skip = page.getByRole("link", { name: translations(locale)("skip"), exact: true });
      assert.ok(await skip.evaluate((element) => element === document.activeElement && element.getBoundingClientRect().top >= 0), `${locale} ${size.width}: Skip shows first`);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.id === "main-content");
      const url = new URL(page.url());
      assert.equal(url.pathname + url.search, path, `${locale} ${size.width}: same page and filter`);
      assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), heading, `${locale} ${size.width}: same heading`);
      await page.context().close();
    }
  }
});

test("a guest goes from Gallery through Publish and the local email code to Upload; the note says where", { timeout: 180_000 }, async (t) => {
  await ensure();
  // The sign-in page says where sign-in returns, in both languages.
  for (const locale of LOCALES) {
    const tr = translations(locale);
    for (const [target, place] of [["/upload", tr("publish")], ["/map", tr("beaches")], [`/media/${photoId}`, tr("returnCapture")], ["/privacy", tr("returnPage")]]) {
      const page = await open("guest", locale, `/login?next=${encodeURIComponent(target)}`, { width: 390, height: 844 });
      await page.getByText(tr("signInReturnTo", { place }), { exact: true }).waitFor();
      await page.context().close();
    }
  }

  // Phone, by touch: Gallery, then Publish in the bottom bar.
  const email = `nav-publish-${Date.now()}@example.test`;
  const made = await context("guest", "en", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await made.newPage();
  await fakeGoogle(page);
  await page.goto(`${fx.origin}/gallery`);
  await page.locator(".site-nav-phone").getByRole("link", { name: "Publish", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
  await page.getByText("After you sign in, you go to: Publish.", { exact: true }).waitFor();
  await requestLink(page, email);
  const { code } = await mailLink(fx.inbox, fx.origin, email);
  await typeCode(page, code, "/upload");
  await page.getByRole("button", { name: "Account menu" }).waitFor();
  const owner = (await fx.sql(`select i.account_id from beachhero_private.better_auth_identities i join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email })).trim();
  if (owner) t.after(() => fx.cleanup(owner));
  await made.close();

  // Wide, by keyboard only: Publish in the top bar, the code, Enter, Upload.
  const email2 = `nav-publish-kb-${Date.now()}@example.test`;
  const desk = await open("guest", "en", "/gallery", { width: 1280, height: 800 });
  await desk.locator(".site-nav-wide .site-nav-publish").focus();
  await desk.keyboard.press("Enter");
  await desk.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
  await desk.getByRole("form", { name: "Sign in with an email code" }).getByLabel("Email", { exact: true }).focus();
  await desk.keyboard.type(email2);
  await desk.keyboard.press("Enter");
  await desk.getByRole("heading", { name: "Check your email" }).waitFor();
  const second = await mailLink(fx.inbox, fx.origin, email2);
  await desk.getByRole("form", { name: "Check your email" }).getByLabel("Login code").focus();
  await desk.keyboard.type(second.code);
  await desk.keyboard.press("Enter");
  await desk.waitForURL((url) => url.pathname === "/upload");
  const owner2 = (await fx.sql(`select i.account_id from beachhero_private.better_auth_identities i join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email: email2 })).trim();
  if (owner2) t.after(() => fx.cleanup(owner2));
  await desk.context().close();

  // The header door on a filtered Gallery returns to that same Gallery.
  const spanish = await open("guest", "es-CR", "/gallery?beach=pavones&date=2025-12-04", { width: 820, height: 700 });
  await spanish.getByRole("link", { name: translations("es-CR")("accountSignIn") }).click();
  await spanish.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/gallery?beach=pavones&date=2025-12-04");
  await spanish.getByText(translations("es-CR")("signInReturnTo", { place: translations("es-CR")("footage") }), { exact: true }).waitFor();
  await spanish.context().close();
});

test("the Account disclosure: role-aware items, Escape returns focus, Tab out closes, outside click closes", { timeout: 180_000 }, async () => {
  await ensure();
  for (const who of ["member", "moderator"] as Who[]) {
    for (const locale of LOCALES) {
      const tr = translations(locale);
      for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
        const where = `${who} ${locale} ${size.width}px`;
        const page = await open(who, locale, "/gallery", size);
        const button = page.getByRole("button", { name: tr("accountMenu"), exact: true });
        assert.equal(await button.getAttribute("aria-haspopup"), null, `${where}: a disclosure, not a menu`);
        assert.equal(await button.getAttribute("aria-expanded"), "false");
        const panel = page.locator(`[id="${await button.getAttribute("aria-controls")}"]`);
        await button.focus();
        await page.keyboard.press("Enter");
        assert.equal(await button.getAttribute("aria-expanded"), "true", `${where}: opens`);
        const items = [tr("myUploads"), tr("settings"), ...(who === "moderator" ? [tr("reports")] : []), tr("signOut")];
        assert.deepEqual((await panel.locator("a, button").allTextContents()).map((text) => text.trim()), items, `${where}: items`);
        for (const item of items) {
          await page.keyboard.press("Tab");
          assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), item, `${where}: Tab to ${item}`);
        }
        await page.keyboard.press("Escape");
        assert.equal(await panel.isHidden(), true, `${where}: Escape closes`);
        assert.ok(await button.evaluate((element) => element === document.activeElement), `${where}: Escape returns focus`);
        assert.equal(await button.getAttribute("aria-expanded"), "false");
        // Shift+Tab from the first item returns to the button and leaves the panel open; Tab past Sign out closes it.
        await page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        assert.equal(await panel.isVisible(), true, `${where}: still open on the button`);
        for (let index = 0; index <= items.length; index++) await page.keyboard.press("Tab");
        assert.equal(await panel.isHidden(), true, `${where}: Tab past the last item closes`);
        // An outside click closes without moving focus back.
        await button.click();
        await page.getByRole("heading", { level: 1 }).click({ position: { x: 4, y: 4 } });
        assert.equal(await panel.isHidden(), true, `${where}: outside click closes`);
        assert.ok(await button.evaluate((element) => element !== document.activeElement), `${where}: outside click does not pull focus back`);
        await page.context().close();
      }
    }
  }
  // Signing out is the existing POST and lands on Home, signed out.
  const leaving = await fx.account("nav-sign-out");
  const page = await open(leaving, "en", "/settings", { width: 390, height: 844 });
  await page.getByRole("button", { name: "Account menu" }).click();
  const posted = page.waitForRequest((request) => new URL(request.url()).pathname === "/auth/signout");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  assert.equal((await posted).method(), "POST");
  await page.waitForURL(`${fx.origin}/`);
  await page.getByRole("link", { name: "BeachHero account sign in" }).waitFor();
  await page.context().close();
});

test("short landscape screens: compact 44 px bar, and the open Account panel scrolls above it", { timeout: 240_000 }, async () => {
  await ensure();
  for (const locale of LOCALES) {
    const tr = translations(locale);
    for (const size of [{ width: 568, height: 320 }, { width: 667, height: 320 }, { width: 740, height: 320 }]) {
      for (const safe of [0, 34]) {
        const where = `moderator ${locale} ${size.width}x${size.height}, bottom inset ${safe}`;
        const page = await open("moderator", locale, "/gallery", size);
        // Headless Chromium has no home indicator; the same custom property that env() feeds simulates one.
        if (safe) await page.evaluate((value) => document.documentElement.style.setProperty("--sab", `${value}px`), safe);
        await page.waitForTimeout(50);
        const bar = await page.evaluate(() => {
          const element = document.querySelector<HTMLElement>(".site-nav-phone")!;
          if (!element.checkVisibility()) return null;
          const rect = element.getBoundingClientRect();
          return { top: rect.top, height: rect.height, items: [...element.querySelectorAll("a")].map((a) => a.getBoundingClientRect().height) };
        });
        if (size.width < 700) {
          assert.ok(bar, `${where}: bar`);
          assert.ok(bar.height >= 56 + safe && bar.height <= 58 + safe, `${where}: compact bar with the inset once (${bar.height})`);
          for (const height of bar.items) assert.ok(height >= 44 && height <= 50, `${where}: compact 44 px targets (${height})`);
        } else assert.equal(bar, null, `${where}: top bar only`);
        const button = page.getByRole("button", { name: tr("accountMenu"), exact: true });
        await button.focus();
        await page.keyboard.press("Enter");
        const items = [tr("myUploads"), tr("settings"), tr("reports"), tr("signOut")];
        for (const item of items) {
          await page.keyboard.press("Tab");
          const fit = await page.evaluate((inset) => {
            const focused = document.activeElement as HTMLElement;
            const panel = focused.closest<HTMLElement>(".site-account-menu")!;
            const ring = focused.getBoundingClientRect();
            const box = panel.getBoundingClientRect();
            const barElement = document.querySelector<HTMLElement>(".site-nav-phone")!;
            const limit = barElement.checkVisibility() ? barElement.getBoundingClientRect().top : window.innerHeight - inset;
            return { text: focused.textContent?.trim(), ringTop: ring.top - 6, ringBottom: ring.bottom + 6, top: box.top, bottom: box.bottom, limit, height: ring.height,
              scrolls: panel.scrollHeight > panel.clientHeight };
          }, safe);
          assert.equal(fit.text, item);
          assert.ok(fit.height >= 44, `${where}: ${item} is 44 px`);
          assert.ok(fit.ringTop >= fit.top && fit.ringBottom <= fit.bottom, `${where}: ${item} focus ring inside the panel ${JSON.stringify(fit)}`);
          assert.ok(fit.bottom <= fit.limit + 0.5, `${where}: panel ends above the bar or inset ${JSON.stringify(fit)}`);
        }
        if (size.width < 700) {
          // All four destinations stay tappable while the panel is open.
          const hits = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".site-nav-phone a")].map((a) => {
            const rect = a.getBoundingClientRect();
            return a.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
          }));
          assert.deepEqual(hits, [true, true, true, true], `${where}: bar reachable`);
        }
        await page.keyboard.press("Escape");
        assert.ok(await button.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return element === document.activeElement && rect.top >= 0 && rect.bottom <= window.innerHeight;
        }), `${where}: Escape leaves the visible Account button focused`);
        await page.context().close();
      }
    }
  }
});

test("on phones the footer, upload actions and media end above the bar", { timeout: 180_000 }, async () => {
  await ensure();
  const clear = async (page: Page, where: string, selector: string) => {
    const locator = page.locator(selector).last();
    await locator.focus();
    const fit = await locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const bar = document.querySelector<HTMLElement>(".site-nav-phone")!.getBoundingClientRect();
      return { bottom: rect.bottom + 6, bar: bar.top };
    });
    assert.ok(fit.bottom <= fit.bar, `${where}: ${selector} focus ring above the bar ${JSON.stringify(fit)}`);
  };
  for (const locale of LOCALES) {
    for (const [who, path] of [["guest", "/gallery"], ["guest", "/"], ["member", "/upload"], ["member", `/media/${"CLIP"}`], ["moderator", "/mod"]] as [Who, string][]) {
      const resolved = path.replace("CLIP", clipId);
      for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
        const where = `${who} ${locale} ${resolved} ${size.width}px`;
        const page = await open(who, locale, resolved, size);
        await clear(page, where, "footer.site-footer a");
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForTimeout(50);
        const end = await page.evaluate(() => ({
          footer: [...document.querySelectorAll("footer.site-footer a")].map((a) => a.getBoundingClientRect().bottom),
          bar: document.querySelector<HTMLElement>(".site-nav-phone")!.getBoundingClientRect().top,
        }));
        for (const bottom of end.footer) assert.ok(bottom <= end.bar, `${where}: footer above the bar when scrolled to the end`);
        if (resolved === "/upload") await clear(page, where, "main form button[type=submit]");
        if (resolved.startsWith("/media/")) {
          const video = await page.locator("video").first().evaluate((element) => {
            element.scrollIntoView({ block: "end" });
            const bar = document.querySelector<HTMLElement>(".site-nav-phone")!.getBoundingClientRect().top;
            return { height: element.getBoundingClientRect().height, room: bar - document.querySelector("header")!.getBoundingClientRect().height };
          });
          assert.ok(video.height <= video.room, `${where}: the clip and its controls fit between header and bar ${JSON.stringify(video)}`);
        }
        await page.context().close();
      }
    }
  }
});

test("switching the language keeps the page and relabels the navigation", { timeout: 60_000 }, async () => {
  await ensure();
  for (const size of [{ width: 320, height: 568 }, { width: 820, height: 700 }]) {
    const page = await open("member", "en", "/gallery?beach=pavones&date=2025-12-04", size);
    await page.getByRole("button", { name: "Español", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.lang === "es-CR");
    const url = new URL(page.url());
    assert.equal(url.pathname + url.search, "/gallery?beach=pavones&date=2025-12-04");
    await page.getByRole("navigation", { name: MAIN("es-CR"), exact: true }).getByRole("link", { name: "Playas", exact: true }).waitFor();
    await page.getByRole("button", { name: "English", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.lang === "en");
    await page.context().close();
  }
});

// Review of f0c36be (Reviewer B, finding 1): from 700 px the sticky header wraps at a much larger text size. On a
// short window it must not cover the Upload file label, and the file error must still show whole; the one-row header
// at the standard size stays sticky.
test("a short window with 200% text: the wrapped header scrolls away and the Upload file error shows whole", { timeout: 180_000 }, async () => {
  await ensure();
  const classic = await launchTestBrowser({ after: (close: () => unknown) => closers.push(close) } as never, { scrollbars: true });
  for (const locale of LOCALES) {
    for (const [width, height, scale] of [[700, 320, 200], [700, 500, 200], [740, 320, 100], [1280, 800, 200]] as const) {
      const where = `${locale} ${width}x${height} ${scale}%`;
      const made = await fx.signedInContext(classic, accounts.member!, { viewport: { width, height } });
      await made.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
      const page = await made.newPage();
      page.setDefaultTimeout(10_000);
      await page.goto(fx.origin + "/upload");
      await page.evaluate(() => document.fonts.ready);
      if (scale !== 100) await page.evaluate((scale) => { document.documentElement.style.fontSize = `${scale}%`; }, scale);
      await page.waitForTimeout(100);
      const header = await page.evaluate(() => {
        const element = document.querySelector<HTMLElement>(".site-top")!;
        return { height: element.getBoundingClientRect().height, position: getComputedStyle(element).position };
      });
      if (scale === 100) assert.ok(header.height <= 73 && header.position === "sticky", `${where}: one sticky row (${JSON.stringify(header)})`);
      if (width === 700 && height === 320) assert.equal(header.position, "relative", `${where}: the wrapped header scrolls with the page`);
      if (height >= 500) assert.equal(header.position, "sticky", `${where}: a taller window keeps it sticky`);

      await page.locator("input[type=file]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic") });
      await page.locator("#upload-error").waitFor();
      await page.waitForFunction(() => document.activeElement?.matches("input[type=file]"));
      const seen = await page.evaluate(() => {
        const field = document.querySelector<HTMLInputElement>("input[type=file]")!;
        const label = field.closest("label")!;
        const text = [...label.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!;
        const range = document.createRange();
        range.selectNodeContents(text);
        const words = range.getBoundingClientRect();
        const head = document.querySelector<HTMLElement>(".site-top")!;
        const top = head.getBoundingClientRect();
        const box = (element: Element) => { const r = element.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
        const hits = [[words.left + 4, words.top + 2], [words.left + 4, words.bottom - 2]]
          .map(([x, y]) => document.elementFromPoint(x, y)).filter((hit) => hit && head.contains(hit)).length;
        return { label: { top: words.top, bottom: words.bottom }, field: box(field), alert: box(document.getElementById("upload-error")!),
          header: { top: top.top, bottom: top.bottom }, sticky: getComputedStyle(head).position === "sticky", hits, view: innerHeight };
      });
      const clear = seen.sticky ? seen.header.bottom : 0;
      assert.equal(seen.hits, 0, `${where}: nothing of the header over the file label ${JSON.stringify(seen)}`);
      assert.ok(seen.label.top >= clear && seen.field.top >= clear, `${where}: label and field below the header ${JSON.stringify(seen)}`);
      assert.ok(seen.alert.bottom <= seen.view, `${where}: the whole message on screen ${JSON.stringify(seen)}`);
      await made.close();
    }
  }
});

// Review of f0c36be (Reviewer B, finding 2): on an account page the open panel exposes one current page (its item),
// the closed opener carries it otherwise, and choosing the page already shown returns focus to the opener, while
// another page still starts the next Tab at Skip.
test("Account on its own pages: one current marker open or closed, and the current item returns focus to the opener", { timeout: 120_000 }, async () => {
  await ensure();
  const current = (page: Page) => page.evaluate(() => [...document.querySelectorAll("[aria-current]")]
    .filter((element) => (element as HTMLElement).checkVisibility())
    .map((element) => `${element.getAttribute("aria-label") ?? element.textContent?.trim()}=${element.getAttribute("aria-current")}`));
  for (const locale of LOCALES) {
    const tr = translations(locale);
    for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      const where = `${locale} ${size.width}px`;
      const page = await open("moderator", locale, "/settings", size);
      const opener = page.getByRole("button", { name: tr("accountMenu"), exact: true });
      assert.deepEqual(await current(page), [`${tr("accountMenu")}=page`], `${where}: closed, the opener is current`);
      await opener.focus();
      await page.keyboard.press("Enter");
      await page.locator(".site-account-menu:not([hidden])").waitFor();
      assert.deepEqual(await current(page), [`${tr("settings")}=page`], `${where}: open, only the matching item is current`);
      // Keyboard: Tab to Settings (after My uploads) and press Enter on the page already shown.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), tr("settings"));
      await page.keyboard.press("Enter");
      await page.locator(".site-account-menu[hidden]").waitFor({ state: "attached" });
      await page.waitForFunction(() => document.activeElement?.matches(".site-account"));
      assert.ok(await opener.evaluate((button) => button.matches(":focus-visible") && button.checkVisibility()), `${where}: the opener has visible focus`);
      assert.equal(new URL(page.url()).pathname, "/settings");
      assert.deepEqual(await current(page), [`${tr("accountMenu")}=page`], `${where}: closed again, the opener is current`);
      // From another page, choosing Settings goes there and the next Tab starts at Skip.
      await page.goto(fx.origin + "/gallery");
      await opener.focus();
      await page.keyboard.press("Enter");
      await page.locator(".site-account-menu:not([hidden])").getByRole("link", { name: tr("settings"), exact: true }).focus();
      // The page change resets the Tab start once the new page has rendered; wait for that, not just the URL.
      await page.evaluate(() => document.addEventListener("focusin", (event) => {
        if (event.target === document.body) document.documentElement.dataset.tabReset = "";
      }, { once: false }));
      await page.keyboard.press("Enter");
      await page.waitForURL((url) => url.pathname === "/settings");
      await page.waitForFunction(() => "tabReset" in document.documentElement.dataset);
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), tr("skip"), `${where}: a new page starts at Skip`);
      await page.context().close();
    }
  }
});

// Review of f0c36be (Reviewer B, finding 3): a destination still focused when the window crosses 700 px hands focus
// to the same destination; one the person dismissed with a press elsewhere stays dismissed.
test("crossing 700 px: a focused destination hands over, a dismissed one does not come back", { timeout: 60_000 }, async () => {
  await ensure();
  const page = await open("member", "en", "/map", { width: 390, height: 844 });
  await page.locator(".site-nav-phone .site-nav-footage").focus();
  await page.setViewportSize({ width: 820, height: 800 });
  await page.waitForFunction(() => document.activeElement?.matches(".site-nav-wide .site-nav-footage"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.activeElement?.matches(".site-nav-phone .site-nav-footage"));
  // Dismiss: press the blank top-left of the header.
  await page.mouse.click(2, 2);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "the press cleared focus");
  await page.setViewportSize({ width: 820, height: 800 });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "a resize leaves it cleared");
  await page.context().close();
});

// Review of 058824a (Reviewer B): on a short window with much larger text the wide header scrolls with the page.
// A destination focused in the phone bar of a scrolled page, handed over when the window crosses 700 px, must end
// in view with its focus ring; when the header still sticks (standard text) the page must not move at all.
test("crossing 700 px on a scrolled short page: the handed-over destination is in view, the page moves only if needed", { timeout: 180_000 }, async () => {
  await ensure();
  const classic = await launchTestBrowser({ after: (close: () => unknown) => closers.push(close) } as never, { scrollbars: true });
  for (const locale of LOCALES) for (const scale of [100, 200]) for (const [from, to] of [["home", ".site-brand"], ["footage", ".site-nav-wide .site-nav-footage"]]) {
    const where = `${locale} ${scale}% ${from}`;
    const made = await classic.newContext({ viewport: { width: 390, height: 320 } });
    await made.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
    const page = await made.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(fx.origin + "/privacy");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--site-bar-block") !== "");
    if (scale !== 100) await page.evaluate((scale) => { document.documentElement.style.fontSize = `${scale}%`; }, scale);
    const phone = page.locator(`.site-nav-phone .site-nav-${from}`);
    await phone.focus();
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForFunction(() => scrollY >= 300);
    assert.equal(await phone.evaluate((node) => node === document.activeElement), true, `${where}: focused before`);
    await page.setViewportSize({ width: 700, height: 320 });
    await page.waitForFunction((to) => document.activeElement?.matches(to), to);
    await page.waitForTimeout(150);
    const seen = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      const style = getComputedStyle(element);
      const ring = parseFloat(style.outlineWidth) + Math.max(0, parseFloat(style.outlineOffset));
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      return { top: box.top - ring, bottom: box.bottom + ring, view: innerHeight, hit: Boolean(hit && element.contains(hit)),
        visible: element.matches(":focus-visible"), header: getComputedStyle(document.querySelector(".site-top")!).position, scrollY };
    });
    assert.ok(seen.top >= 0 && seen.bottom <= seen.view && seen.hit && seen.visible, `${where}: in view with its ring ${JSON.stringify(seen)}`);
    if (seen.header === "sticky") assert.ok(seen.scrollY >= 300, `${where}: a sticky header needs no scroll ${JSON.stringify(seen)}`);
    else assert.equal(scale, 200, `${where}: only much larger text lets the header scroll ${JSON.stringify(seen)}`);
    await made.close();
  }
});

// QA of f0c36be: at the narrowest width with large text the bar labels wrap only between words ("Publicar" whole).
test("narrow bar labels wrap between words only, at the standard size and with large text", { timeout: 120_000 }, async () => {
  await ensure();
  for (const locale of LOCALES) for (const scale of [100, 150, 200]) for (const width of [320, 360]) {
    const where = `${locale} ${width}px ${scale}%`;
    const page = await open("guest", locale, "/gallery", { width, height: 568 }, { isMobile: true, hasTouch: true });
    if (scale !== 100) await page.addStyleTag({ content: `html { font-size: ${scale}% !important; }` });
    await page.waitForTimeout(100);
    const split = await page.evaluate(() => {
      const broken: string[] = [];
      for (const label of document.querySelectorAll<HTMLElement>(".site-nav-phone .site-nav-label")) {
        const text = label.firstChild!;
        const words = text.textContent!.split(/(\s+)/);
        let at = 0;
        for (const word of words) {
          if (word.trim()) {
            const range = document.createRange();
            range.setStart(text, at);
            range.setEnd(text, at + word.length);
            const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
            if (lines.size > 1) broken.push(word);
          }
          at += word.length;
        }
        const link = label.closest("a")!;
        if (label.scrollWidth > link.clientWidth + 1) broken.push(`${label.textContent} spills`);
      }
      return broken;
    });
    assert.deepEqual(split, [], `${where}: words kept whole`);
    const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".site-nav-phone a")]
      .map((a) => a.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length);
    assert.equal(small, 0, `${where}: 44 px targets`);
    await page.context().close();
  }
});

// The signed-in viewer's own photo in the Account circle, read the way a person sees it.
type NavPhoto = { src: string | null; loaded: boolean; icon: boolean };
function navPhoto(page: Page): Promise<NavPhoto> {
  return page.evaluate(() => {
    const avatar = document.querySelector(".site-account .site-avatar");
    const image = avatar?.querySelector("img");
    return { src: image?.getAttribute("src") ?? null, loaded: Boolean(image?.complete && image.naturalWidth > 0), icon: Boolean(avatar?.querySelector("svg")) };
  });
}
const ICON: NavPhoto = { src: null, loaded: false, icon: true };
const waitIcon = (page: Page) => page.waitForFunction(() => {
  const avatar = document.querySelector(".site-account .site-avatar");
  return Boolean(avatar && !avatar.querySelector("img") && avatar.querySelector("svg"));
});
/** Waits for the photo of `username` to show in the Account circle; returns its versioned address. */
async function waitPhoto(page: Page, username: string, not?: string) {
  await page.waitForFunction(([name, old]) => {
    const image = document.querySelector<HTMLImageElement>(".site-account .site-avatar img");
    const src = image?.getAttribute("src");
    return Boolean(src?.startsWith(`/api/profile/avatar/${name}?v=`) && src !== old && image!.complete && image!.naturalWidth > 0);
  }, [username, not ?? null] as const);
  return (await navPhoto(page)).src!;
}
/** The colour in the middle of the Account circle as drawn on screen. */
async function circleColour(page: Page) {
  const shot = await page.locator(".site-account .site-avatar").screenshot();
  const { data, info } = await sharp(shot).raw().toBuffer({ resolveWithObject: true });
  const at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  return { r: data[at], g: data[at + 1], b: data[at + 2] };
}
/** The photo fills the existing round circle inside its ring, and the button keeps its size and name. */
async function photoFit(page: Page) {
  return page.evaluate(() => {
    const button = document.querySelector<HTMLElement>(".site-account")!;
    const avatar = button.querySelector<HTMLElement>(".site-avatar")!;
    const image = avatar.querySelector("img")!;
    const outer = avatar.getBoundingClientRect();
    const inner = image.getBoundingClientRect();
    const style = getComputedStyle(image);
    return {
      circle: [outer.width, outer.height], image: [inner.width, inner.height],
      inside: inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom,
      round: style.borderRadius === "50%" && getComputedStyle(avatar).borderRadius === "50%", fit: style.objectFit,
      button: button.getBoundingClientRect().height, hidden: avatar.getAttribute("aria-hidden"), alt: image.getAttribute("alt"),
    };
  });
}
const solid = (r: number, g: number, b: number) =>
  sharp({ create: { width: 640, height: 480, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();

test("the Account button shows the signed-in viewer's own photo, and the person icon when there is none to show", { timeout: 300_000 }, async () => {
  await ensure();
  const tr = translations("en");
  const alice = await fx.account("nav-photo-a");
  const bob = await fx.account("nav-photo-b");
  const tag = Date.now().toString(36);
  const names = { alice: `navphotoa${tag}`, bob: `navphotob${tag}`, renamed: `navphotoc${tag}` };
  const [coral, yellow, blue] = await Promise.all([solid(255, 107, 107), solid(250, 220, 40), solid(40, 90, 220)]);
  const isCoral = ({ r, g, b }: { r: number; g: number; b: number }) => r > 200 && g < 160 && b < 160;
  const isYellow = ({ r, g, b }: { r: number; g: number; b: number }) => r > 200 && g > 180 && b < 120;
  const isBlue = ({ r, g, b }: { r: number; g: number; b: number }) => r < 110 && g < 160 && b > 170;

  async function claim(page: Page, username: string) {
    await page.locator("[name=username]").fill(username);
    await page.getByRole("button", { name: tr("profileSave"), exact: true }).click();
    await page.getByRole("status").filter({ hasText: tr("profileSaved") }).waitFor();
  }
  async function photo(page: Page, bytes: Buffer, action: "profileAvatarUpload" | "profileAvatarReplace") {
    await page.locator("input[name=avatar]").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: bytes });
    await page.getByRole("button", { name: tr(action), exact: true }).click();
    await page.getByRole("status").filter({ hasText: tr("profileAvatarSaved") }).waitFor();
  }
  const kept = (page: Page) => page.evaluate(() => (window as never as { kept?: boolean }).kept === true);

  // Phone, in Settings: no photo yet shows the person icon.
  const settings = await open(alice, "en", "/settings", { width: 390, height: 844 }, { hasTouch: true });
  assert.deepEqual(await navPhoto(settings), ICON, "no username or photo yet");
  await claim(settings, names.alice);
  assert.deepEqual(await navPhoto(settings), ICON, "a username without a photo");

  // Upload: the header follows at once, without a reload; an unsaved bio draft stays.
  await settings.locator("[name=bio]").fill("Unsaved draft");
  await settings.evaluate(() => { (window as never as { kept: boolean }).kept = true; });
  await photo(settings, coral, "profileAvatarUpload");
  const first = await waitPhoto(settings, names.alice);
  assert.ok(await kept(settings), "no full reload");
  assert.equal(await settings.locator("[name=bio]").inputValue(), "Unsaved draft", "the Settings draft stays");
  assert.ok(isCoral(await circleColour(settings)), "the coral photo shows in the circle");
  const phoneFit = await photoFit(settings);
  assert.deepEqual(phoneFit, { circle: [28, 28], image: [26, 26], inside: true, round: true, fit: "cover", button: 44, hidden: "true", alt: "" }, "phone fit");
  assert.deepEqual((await snapshot(settings)).problems, [], "phone header with the photo");

  // The button keeps its name, disclosure and keyboard behaviour, with a visible focus ring.
  const button = settings.getByRole("button", { name: tr("accountMenu"), exact: true });
  assert.equal(await button.count(), 1);
  await button.focus();
  await settings.keyboard.press("Enter");
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  await settings.keyboard.press("Escape");
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  const ring = await button.evaluate((element) => element === document.activeElement && element.matches(":focus-visible")
    && getComputedStyle(element).outlineStyle !== "none" && parseFloat(getComputedStyle(element).outlineWidth) >= 2);
  assert.ok(ring, "focus returns to the button with a visible ring");

  // Replace: the new version shows at once.
  await photo(settings, yellow, "profileAvatarReplace");
  const second = await waitPhoto(settings, names.alice, first);
  assert.notEqual(second, first);
  assert.ok(isYellow(await circleColour(settings)), "the replacement shows");
  assert.ok(await kept(settings));
  assert.equal(await settings.locator("[name=bio]").inputValue(), "Unsaved draft");

  // Desktop, Spanish, another page: the same photo in the same circle.
  const wide = await open(alice, "es-CR", "/gallery", { width: 1280, height: 800 });
  assert.equal(await waitPhoto(wide, names.alice), second);
  assert.equal(await wide.getByRole("button", { name: translations("es-CR")("accountMenu"), exact: true }).count(), 1);
  assert.deepEqual({ ...(await photoFit(wide)), button: undefined }, { ...phoneFit, button: undefined }, "desktop fit");
  assert.ok(isYellow(await circleColour(wide)));
  assert.deepEqual((await snapshot(wide)).problems, [], "desktop header with the photo");

  // The photo is the viewer's, never the page's: Bob, without a photo, on Alice's profile keeps the icon.
  const other = await open(bob, "en", `/u/${names.alice}`, { width: 390, height: 844 });
  await other.locator(".public-profile .profile-avatar img:not(.profile-avatar-placeholder)").waitFor();
  assert.deepEqual(await navPhoto(other), ICON, "another viewer does not get the profile owner's photo");
  await other.goto(`${fx.origin}/settings`);
  await claim(other, names.bob);
  await photo(other, blue, "profileAvatarUpload");
  await waitPhoto(other, names.bob);
  assert.ok(isBlue(await circleColour(other)));
  await other.goto(`${fx.origin}/u/${names.alice}`);
  assert.ok((await waitPhoto(other, names.bob)).includes(names.bob), "Bob sees his own photo on Alice's page");
  await wide.reload();
  assert.equal(await waitPhoto(wide, names.alice), second, "Alice still sees hers");

  // Hidden profile: the person icon at once (its photo is not served while hidden); public again brings it back.
  await settings.getByRole("button", { name: tr("profileHide"), exact: true }).click();
  await settings.getByRole("dialog").getByRole("button", { name: tr("profileHide"), exact: true }).click();
  await settings.getByRole("status").filter({ hasText: tr("profileHidden") }).waitFor();
  await waitIcon(settings);
  await wide.reload();
  assert.deepEqual(await navPhoto(wide), ICON, "hidden on a fresh page too");
  await settings.getByRole("button", { name: tr("profileShow"), exact: true }).click();
  await settings.getByRole("dialog").getByRole("button", { name: tr("profileShow"), exact: true }).click();
  await settings.getByRole("status").filter({ hasText: tr("profileShown") }).waitFor();
  assert.equal(await waitPhoto(settings, names.alice), second);
  assert.ok(await kept(settings));
  assert.equal(await settings.locator("[name=bio]").inputValue(), "Unsaved draft");

  // A new username moves the photo's address; the header follows.
  await settings.locator("[name=username]").fill(names.renamed);
  await settings.getByRole("button", { name: tr("profileSave"), exact: true }).click();
  await settings.getByRole("status").filter({ hasText: tr("profileSaved") }).waitFor();
  await waitPhoto(settings, names.renamed);

  // An image that cannot be fetched keeps the person icon.
  await wide.route("**/api/profile/avatar/**", (route) => route.fulfill({ status: 503 }));
  await wide.reload();
  await waitIcon(wide);
  await wide.unroute("**/api/profile/avatar/**");
  await wide.context().close();

  // Sign out, then Bob signs in in the same browser: no request for, or sight of, Alice's photo.
  const avatarRequests: string[] = [];
  settings.on("request", (request) => { if (request.url().includes("/api/profile/avatar/")) avatarRequests.push(request.url()); });
  await settings.getByRole("button", { name: tr("accountMenu"), exact: true }).click();
  await settings.getByRole("button", { name: tr("signOut"), exact: true }).click();
  await settings.waitForURL(`${fx.origin}/`);
  await settings.getByRole("link", { name: tr("accountSignIn") }).waitFor();
  assert.equal(await settings.locator(".site-avatar, .site-account img").count(), 0, "signed out: no photo, no circle");
  await settings.goto(`${fx.origin}/login?next=%2Fgallery`);
  await requestLink(settings, bob.email);
  const { code } = await mailLink(fx.inbox, fx.origin, bob.email);
  const form = settings.getByRole("form", { name: "Check your email" });
  await form.getByLabel("Login code").fill(code);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
  await settings.waitForURL(`${fx.origin}/gallery`);
  await waitPhoto(settings, names.bob);
  assert.ok(isBlue(await circleColour(settings)), "Bob's photo, not Alice's");
  assert.deepEqual(avatarRequests.filter((url) => !url.includes(`/api/profile/avatar/${names.bob}?`)), [], "no request for another account's photo");
  await settings.context().close();

  // Removal: back to the person icon at once.
  await other.goto(`${fx.origin}/settings`);
  await other.evaluate(() => { (window as never as { kept: boolean }).kept = true; });
  await other.getByRole("button", { name: tr("profileAvatarRemove"), exact: true }).click();
  await other.getByRole("status").filter({ hasText: tr("profileAvatarRemoved") }).waitFor();
  await waitIcon(other);
  assert.ok(await kept(other));
  await other.reload();
  assert.deepEqual(await navPhoto(other), ICON, "removed on a fresh page too");
  await other.context().close();
});

// Release holds on the first version: a refetch after a saved photo could replace Settings with its read error and
// lose the draft, and a failed image address stayed failed after hide, then show.
test("a failed Settings read after saved photo changes keeps the form and its draft; Account shows only confirmed addresses", { timeout: 180_000 }, async () => {
  await ensure();
  const tr = translations("en");
  const account = await fx.account("nav-photo-read");
  const name = `navphotor${Date.now().toString(36)}`;
  const page = await open(account, "en", "/settings", { width: 390, height: 844 }, { hasTouch: true });
  await page.locator("[name=username]").fill(name);
  await page.getByRole("button", { name: tr("profileSave"), exact: true }).click();
  await page.getByRole("status").filter({ hasText: tr("profileSaved") }).waitFor();
  await page.locator("[name=bio]").fill("Typed, not saved");
  await page.locator("[name=instagram]").fill("draftbeach");
  await page.evaluate(() => { (window as never as { kept: boolean }).kept = true; });
  const refetches: string[] = [];
  page.on("request", (request) => { if (request.headers().rsc === "1") refetches.push(request.url()); });
  const draft = async (where: string) => {
    assert.ok(await page.evaluate(() => (window as never as { kept?: boolean }).kept === true), `${where}: no full reload`);
    assert.equal(await page.locator("[name=bio]").inputValue(), "Typed, not saved", `${where}: bio draft`);
    assert.equal(await page.locator("[name=instagram]").inputValue(), "draftbeach", `${where}: Instagram draft`);
    assert.equal(await page.getByText(tr("profileLoadOwnFailed"), { exact: true }).count(), 0, `${where}: the form is not replaced`);
  };
  const written = (method: string, path: string) => page.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === method);
  const ownAvatar = (response: { headers(): Record<string, string> }) => response.headers()["beachhero-own-avatar"] ?? null;
  const visibility = async (action: "profileHide" | "profileShow", done: "profileHidden" | "profileShown") => {
    const response = written(action === "profileHide" ? "DELETE" : "PUT", "/api/profile/visibility");
    await page.getByRole("button", { name: tr(action), exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: tr(action), exact: true }).click();
    await page.getByRole("status").filter({ hasText: tr(done) }).waitFor();
    return response;
  };
  const upload = async (bytes: Buffer, action: "profileAvatarUpload" | "profileAvatarReplace") => {
    const response = written("PUT", "/api/profile/avatar");
    await page.locator("input[name=avatar]").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: bytes });
    await page.getByRole("button", { name: tr(action), exact: true }).click();
    await page.getByRole("status").filter({ hasText: tr("profileAvatarSaved") }).waitFor();
    return response;
  };

  // A photo while reads work: Account takes the address the write confirmed.
  const confirmed = await upload(await solid(250, 220, 40), "profileAvatarUpload");
  const first = await waitPhoto(page, name);
  assert.equal(ownAvatar(confirmed), first);

  // Only the viewer's own-profile read fails; the photo and visibility writes still succeed.
  await fx.operator.query("alter function public.own_public_profile() rename to nav_test_own_public_profile");
  let restored = false;
  const restore = async () => {
    if (restored) return;
    restored = true;
    await fx.operator.query("alter function public.nav_test_own_public_profile() rename to own_public_profile");
  };
  try {
    const fresh = await page.context().request.get(`${fx.origin}/settings`);
    assert.ok((await fresh.text()).includes(tr("profileLoadOwnFailed")), "a fresh Settings read fails now");

    // A replacement saves, but its current address cannot be read back: Account keeps what it had, never a guess.
    const replaced = await upload(await solid(255, 107, 107), "profileAvatarReplace");
    assert.equal(replaced.status(), 200, "the photo write succeeded");
    assert.equal(ownAvatar(replaced), null, "no address without a read-back");
    await draft("after the replacement");
    assert.equal((await navPhoto(page)).src, first);

    // Hidden needs no read: no photo. Public again cannot be confirmed, so Account stays on the icon.
    assert.equal(ownAvatar(await visibility("profileHide", "profileHidden")), "none");
    await waitIcon(page);
    assert.equal(ownAvatar(await visibility("profileShow", "profileShown")), null);
    assert.deepEqual(await navPhoto(page), ICON);
    const removed = written("DELETE", "/api/profile/avatar");
    await page.getByRole("button", { name: tr("profileAvatarRemove"), exact: true }).click();
    await page.getByRole("status").filter({ hasText: tr("profileAvatarRemoved") }).waitFor();
    assert.equal(ownAvatar(await removed), "none");
    assert.deepEqual(await navPhoto(page), ICON);
    await draft("after the replacement, hide, show and removal");

    // Reads work again: the next write confirms its address and Account follows, still in the same document.
    await restore();
    const again = await upload(await solid(40, 90, 220), "profileAvatarUpload");
    const last = await waitPhoto(page, name, first);
    assert.equal(ownAvatar(again), last);
    await draft("after a confirmed upload");
    assert.deepEqual(refetches, [], "Settings is never refetched for the header");
    await page.reload();
    assert.equal(await waitPhoto(page, name), last, "a fresh page agrees");
  } finally {
    await restore();
    await page.context().close();
  }
});

test("after an image failure, showing the profile again retries the same photo; the Account button stays put", { timeout: 120_000 }, async () => {
  await ensure();
  const tr = translations("en");
  const account = await fx.account("nav-photo-retry");
  const name = `navphotot${Date.now().toString(36)}`;
  const made = await context(account, "en", { viewport: { width: 390, height: 844 }, hasTouch: true });
  const headers = { origin: fx.origin };
  assert.equal((await made.request.patch(`${fx.origin}/api/profile`, { headers, data: { username: name } })).status(), 200);
  const put = await made.request.put(`${fx.origin}/api/profile/avatar`, {
    headers: { ...headers, "content-type": "image/jpeg" }, data: await solid(250, 220, 40),
  });
  assert.equal(put.status(), 200);
  const path = `/api/profile/avatar/${name}?v=${(await put.json()).version}`;
  const page = await made.newPage();
  page.setDefaultTimeout(10_000);
  await fakeGoogle(page);

  // The photo fails while the page loads: the person icon.
  let faults = 0;
  const exact = (url: URL) => url.pathname + url.search === path;
  await page.route(exact, (route) => { faults++; return route.fulfill({ status: 503 }); });
  await page.goto(`${fx.origin}/settings`);
  await waitIcon(page);
  assert.ok(faults > 0, "the header's request for the photo failed");
  await page.unroute(exact);

  await page.locator("[name=bio]").fill("Typed, not saved");
  await page.evaluate(() => {
    const state = window as never as { kept: boolean; accountButton: Element | null };
    state.kept = true;
    state.accountButton = document.querySelector(".site-account");
  });
  // Hidden (no address), then public again (the same address): Account tries it again and shows it.
  for (const [action, done] of [["profileHide", "profileHidden"], ["profileShow", "profileShown"]] as const) {
    await page.getByRole("button", { name: tr(action), exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: tr(action), exact: true }).click();
    await page.getByRole("status").filter({ hasText: tr(done) }).waitFor();
    if (action === "profileHide") await waitIcon(page);
  }
  assert.equal(await waitPhoto(page, name), path, "the same address, retried");
  const after = await page.evaluate(() => {
    const state = window as never as { kept?: boolean; accountButton?: Element | null };
    const button = document.querySelector(".site-account");
    return { kept: state.kept === true, same: button === state.accountButton, expanded: button?.getAttribute("aria-expanded"), name: button?.getAttribute("aria-label") };
  });
  assert.deepEqual(after, { kept: true, same: true, expanded: "false", name: tr("accountMenu") }, "the same button, closed, named, no reload");
  assert.equal(await page.locator("[name=bio]").inputValue(), "Typed, not saved");

  // The menu stays open and focus stays on the button while the photo inside it is swapped.
  const button = page.getByRole("button", { name: tr("accountMenu"), exact: true });
  await button.focus();
  await page.keyboard.press("Enter");
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  await page.route(exact, (route) => route.fulfill({ status: 503 }));
  await page.evaluate(() => document.querySelector<HTMLImageElement>(".site-account .site-avatar img")!.dispatchEvent(new Event("error")));
  await waitIcon(page);
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  assert.ok(await button.evaluate((element) => element === document.activeElement), "focus stays on the button");
  await page.context().close();
});

// Release holds on 5081a66: an in-tab update must never outlive a newer server render, must carry the current
// username, and must never show one viewer's photo for another.
async function switchLanguage(page: Page, to: Locale) {
  await page.getByRole("button", { name: to === "en" ? "English" : "Español", exact: true }).click();
  await page.waitForFunction((lang) => document.documentElement.lang === lang, to);
}
async function namedWithPhoto(account: Account, name: string, bytes?: Buffer) {
  const made = await context(account, "en", { viewport: { width: 390, height: 844 }, hasTouch: true });
  const headers = { origin: fx.origin };
  assert.equal((await made.request.patch(`${fx.origin}/api/profile`, { headers, data: { username: name } })).status(), 200);
  if (bytes) {
    const put = await made.request.put(`${fx.origin}/api/profile/avatar`, { headers: { ...headers, "content-type": "image/jpeg" }, data: bytes });
    assert.equal(put.status(), 200);
  }
  const page = await made.newPage();
  page.setDefaultTimeout(10_000);
  await fakeGoogle(page);
  return { made, page, headers };
}

test("a newer server render that says hidden wins over an earlier in-tab photo update, even when it repeats null", { timeout: 120_000 }, async () => {
  await ensure();
  const tr = translations("en");
  const name = `navphotoh${Date.now().toString(36)}`;
  const { made, page, headers } = await namedWithPhoto(await fx.account("nav-photo-hide"), name);
  await page.goto(`${fx.origin}/settings`);
  assert.deepEqual(await navPhoto(page), ICON, "the first server render has no photo");
  await page.locator("input[name=avatar]").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await solid(255, 107, 107) });
  await page.getByRole("button", { name: tr("profileAvatarUpload"), exact: true }).click();
  const path = await waitPhoto(page, name);

  // Moving to another page inside the app is not a new render of the header: the confirmed photo stays, no full load.
  await page.evaluate(() => { (window as never as { kept: boolean }).kept = true; });
  await page.locator('a[href="/gallery"]:visible').first().click();
  await page.waitForURL((url) => url.pathname === "/gallery");
  assert.equal(await waitPhoto(page, name), path, "a soft navigation keeps the confirmed photo");
  assert.ok(await page.evaluate(() => (window as never as { kept?: boolean }).kept === true), "no full load");

  // A fresh server render with the photo; then another tab hides the profile; then a fresh render says null again.
  await switchLanguage(page, "es-CR");
  assert.equal(await waitPhoto(page, name), path);
  assert.equal((await made.request.delete(`${fx.origin}/api/profile/visibility`, { headers })).status(), 204, "hidden in another tab");
  await switchLanguage(page, "en");
  await waitIcon(page);
  assert.equal((await made.request.get(`${fx.origin}${path}`)).status(), 404, "the photo is not served while hidden");
  await page.waitForTimeout(500);
  assert.deepEqual(await navPhoto(page), ICON, "the earlier update does not come back");
  await made.close();
});

test("a replacement after another tab renamed the profile shows the photo under the current name", { timeout: 120_000 }, async () => {
  await ensure();
  const tr = translations("en");
  const tag = Date.now().toString(36);
  const names = { old: `navphotoo${tag}`, renamed: `navphoton${tag}` };
  const { made, page, headers } = await namedWithPhoto(await fx.account("nav-photo-rename"), names.old, await solid(250, 220, 40));
  await page.goto(`${fx.origin}/settings`);
  const first = await waitPhoto(page, names.old);
  await page.locator("[name=bio]").fill("Typed, not saved");
  await page.evaluate(() => { (window as never as { kept: boolean }).kept = true; });

  assert.equal((await made.request.patch(`${fx.origin}/api/profile`, { headers, data: { username: names.renamed } })).status(), 200, "renamed in another tab");
  await page.locator("input[name=avatar]").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await solid(40, 90, 220) });
  await page.getByRole("button", { name: tr("profileAvatarReplace"), exact: true }).click();
  await page.getByRole("status").filter({ hasText: tr("profileAvatarSaved") }).waitFor();
  const current = await waitPhoto(page, names.renamed, first);
  assert.equal((await made.request.get(`${fx.origin}${current}`)).status(), 200);
  assert.ok(await page.evaluate(() => (window as never as { kept?: boolean }).kept === true), "no full reload");
  assert.equal(await page.locator("[name=bio]").inputValue(), "Typed, not saved");
  await made.close();
});

test("after another tab signs in as a different account, the next server render never shows the earlier viewer's photo", { timeout: 120_000 }, async () => {
  await ensure();
  const tr = translations("en");
  const tag = Date.now().toString(36);
  const alice = await fx.account("nav-photo-first");
  const bob = await fx.account("nav-photo-second");
  const { made, page } = await namedWithPhoto(alice, `navphotof${tag}`);
  const other = await context(bob, "en");
  assert.equal((await other.request.patch(`${fx.origin}/api/profile`, { headers: { origin: fx.origin }, data: { username: `navphotos${tag}` } })).status(), 200);
  await other.close();

  // Alice: no photo in the first server render, then one from an in-tab update.
  await page.goto(`${fx.origin}/settings`);
  assert.deepEqual(await navPhoto(page), ICON);
  await page.locator("input[name=avatar]").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: await solid(255, 107, 107) });
  await page.getByRole("button", { name: tr("profileAvatarUpload"), exact: true }).click();
  await waitPhoto(page, `navphotof${tag}`);

  // Another tab of this browser signs in as Bob, who has no photo either; this tab's next server render names Bob.
  await made.addCookies(fx.cookies(bob));
  await switchLanguage(page, "es-CR");
  await waitIcon(page);
  await page.waitForTimeout(500);
  assert.deepEqual(await navPhoto(page), ICON, "Bob's header, not Alice's photo");
  assert.equal(await page.getByRole("button", { name: translations("es-CR")("accountMenu"), exact: true }).count(), 1);
  await made.close();
});

// Release hold on e35c223: an answer that was still on its way when a newer server render arrived is older than
// that render, even for the same viewer.
test("a late answer to an earlier Hide never overrides a newer server render that shows the photo again", { timeout: 120_000 }, async () => {
  await ensure();
  const tr = translations("en");
  const es = translations("es-CR");
  const name = `navphotol${Date.now().toString(36)}`;
  const { made, page, headers } = await namedWithPhoto(await fx.account("nav-photo-late"), name, await solid(250, 220, 40));
  await page.goto(`${fx.origin}/settings`);
  const path = await waitPhoto(page, name);
  await page.locator("[name=bio]").fill("Typed, not saved");
  await page.evaluate(() => { (window as never as { kept: boolean }).kept = true; });

  // Hide reaches the server and is saved there, but its answer is held back on the way to this tab.
  const committed = Promise.withResolvers<number>();
  const deliver = Promise.withResolvers<void>();
  const visibility = (url: URL) => url.pathname === "/api/profile/visibility";
  await page.route(visibility, async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    const response = await route.fetch();
    committed.resolve(response.status());
    await deliver.promise;
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: tr("profileHide"), exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: tr("profileHide"), exact: true }).click();
  assert.equal(await committed.promise, 204, "Hide was saved");
  assert.equal((await made.request.get(`${fx.origin}${path}`)).status(), 404, "hidden on the server");

  // Another tab shows the profile again; then this tab's language switch brings a server render with the photo.
  assert.equal((await made.request.put(`${fx.origin}/api/profile/visibility`, { headers })).status(), 204, "shown in another tab");
  const flight = page.waitForResponse((item) => new URL(item.url()).pathname === "/settings" && Boolean(item.request().headers()["next-action"]));
  await switchLanguage(page, "es-CR");
  assert.ok((await (await flight).text()).includes(`"avatar":"${path}"`), "the newer server render carries the photo");
  assert.equal(await waitPhoto(page, name), path);

  // The held Hide answer arrives last. Settings reports it; the Account button keeps the newer render's photo.
  deliver.resolve();
  await page.getByRole("status").filter({ hasText: es("profileHidden") }).waitFor();
  await page.waitForTimeout(500);
  assert.deepEqual(await navPhoto(page), { src: path, loaded: true, icon: false }, "the late Hide answer is ignored");
  assert.equal((await made.request.get(`${fx.origin}${path}`)).status(), 200, "the photo is public");
  await page.unroute(visibility);

  // Writes started under this render still count: Show keeps the photo, Hide clears it, Remove leaves the icon.
  for (const [action, done] of [["profileShow", "profileShown"], ["profileHide", "profileHidden"]] as const) {
    await page.getByRole("button", { name: es(action), exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: es(action), exact: true }).click();
    await page.getByRole("status").filter({ hasText: es(done) }).waitFor();
    if (action === "profileShow") assert.equal((await navPhoto(page)).src, path, "Show keeps the photo");
  }
  await waitIcon(page);
  await page.getByRole("button", { name: es("profileAvatarRemove"), exact: true }).click();
  await page.getByRole("status").filter({ hasText: es("profileAvatarRemoved") }).waitFor();
  assert.deepEqual(await navPhoto(page), ICON);
  assert.ok(await page.evaluate(() => (window as never as { kept?: boolean }).kept === true), "no full reload");
  assert.equal(await page.locator("[name=bio]").inputValue(), "Typed, not saved");
  await made.close();
});
