// HERO-21 guest menu: on the homepage and in the guest shell (gallery, map, a capture, a public profile) a signed-out
// visitor finds exactly one Publish in the main menu and one Sign in in the header, in English and Spanish. Publish
// goes through the real sign-in (local inbox, emailed code) and lands on Upload; the header's Sign in comes back to
// the page it was chosen on; signed-in navigation is unchanged. The menu fits a 320 px window with a classic scrollbar
// at twice the text size, keeps 44 px targets and a drawn focus ring, follows the phone / tablet / desktop
// breakpoints (699/700, 1099/1100), and its rendered colours keep the Coastal palette at readable contrast.
// Synthetic accounts and addresses only; nothing leaves the machine. Browser emulation, not a physical phone.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import type { Browser, Page } from "playwright";
import { launchTestBrowser, localUrl } from "./lib/browser-harness.mts";
import { mailLink, requestLink, typeCode } from "./lib/browser-email-auth.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";

let fx: BrowserStack;
let paths: string[] = [];
before(async () => {
  fx = await startBrowserStack();
  const owner = await fx.account("guest-menu-owner");
  const capture = await fx.published(owner, { kind: "photo", beach: "uvita", capturedOn: "2025-12-04", caption: "Sample data: guest menu photo" });
  const username = `menu${Date.now().toString(36)}`;
  await fx.as(owner).rpc("save_public_profile", { p_username: username, p_bio: "Sample data: synthetic surfer" });
  paths = ["/", "/gallery", "/gallery?beach=uvita&date=2025-12-04", "/map", `/media/${capture.id}`, `/u/${username}`];
});
after(async () => { await fx?.stop(); });
// One client address asks for every code here; each test starts a fresh 15-minute client window.
beforeEach(async () => { await fx.operator.query("delete from better_auth.auth_budget where starts_with(bucket, 'mail:client:')"); });

type Locale = "en" | "es-CR";
const LABELS = {
  en: { nav: "Main", publish: "Publish", signIn: "Sign in", account: "BeachHero account sign in", share: "Share a capture" },
  "es-CR": { nav: "Navegación principal", publish: "Publicar", signIn: "Ingresar", account: "Ingresar a su cuenta de BeachHero", share: "Comparta una captura" },
} as const;
const SEAFOAM = "rgb(199, 249, 204)";
const INK = "rgb(31, 50, 59)";

const accountFor = (email: string) => fx.sql(`select i.account_id from beachhero_private.better_auth_identities i
  join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
function forget(t: TestContext, email: string) {
  t.after(async () => { const id = accountFor(email); if (id) await fx.cleanup(id); });
}

async function open(browser: Browser, locale: Locale, viewport: { width: number; height: number }, touch = false) {
  const context = await browser.newContext({ viewport, locale: "en-US", isMobile: touch, hasTouch: touch });
  await context.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await fakeGoogle(page);
  return page;
}

async function visit(page: Page, path: string, scale = 100) {
  await page.goto(fx.origin + path);
  await page.evaluate(() => document.fonts.ready);
  if (scale !== 100) await page.evaluate((s) => { document.documentElement.style.fontSize = `${s * 16 / 100}px`; }, scale);
}

const next = (href: string | null) => new URL(href ?? "", fx.origin).searchParams.get("next");
const signInFor = (path: string, locale: Locale) => (path === "/" ? LABELS[locale].signIn : LABELS[locale].account);
const returnFor = (path: string) => (path === "/" ? "/gallery" : path);

/** Every visible link in the page chrome (root header, guest shell header and menu) that goes to the sign-in page. */
const chromeLoginLinks = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll<HTMLAnchorElement>("header.site a, .coastal-header a, .coastal-navigation a")]
    .filter((a) => a.getClientRects().length > 0 && getComputedStyle(a).visibility !== "hidden" && a.getAttribute("href")?.startsWith("/login"))
    .map((a) => a.getAttribute("aria-label") ?? a.textContent!.trim()));

test("HERO-21: one Publish in the menu and one Sign in in the header on the homepage and every guest page, in English and Spanish", { timeout: 300_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const L = LABELS[locale];
    for (const [device, viewport, touch] of [["phone", { width: 390, height: 844 }, true], ["tablet", { width: 820, height: 1180 }, true],
      ["desktop", { width: 1280, height: 800 }, false]] as const) {
      const page = await open(browser, locale, viewport, touch);
      for (const path of paths) {
        const where = `${path} ${device} (${locale})`;
        await visit(page, path);
        const nav = page.getByRole("navigation", { name: L.nav, exact: true });
        const publish = nav.getByRole("link", { name: L.publish, exact: true });
        assert.equal(await publish.count(), 1, `${where}: one Publish in the main menu`);
        assert.equal(await page.getByRole("link", { name: L.publish, exact: true }).count(), 1, `${where}: no second Publish`);
        assert.equal(next(await publish.getAttribute("href")), "/upload", `${where}: Publish signs in for Upload`);
        const signIn = page.getByRole("link", { name: signInFor(path, locale), exact: true });
        assert.equal(await signIn.count(), 1, `${where}: one header Sign in`);
        assert.equal(await signIn.evaluate((a) => Boolean(a.closest("header"))), true, `${where}: Sign in sits in the header`);
        // (the map adds the beach it shows to its address, and Sign in returns to that)
        const back = next(await signIn.getAttribute("href"));
        if (path === "/map") assert.match(back ?? "", /^\/map(\?|$)/, `${where}: Sign in returns here`);
        else assert.equal(back, returnFor(path), `${where}: Sign in returns here`);
        assert.deepEqual((await chromeLoginLinks(page)).sort(), [L.publish, signInFor(path, locale)].sort(), `${where}: only these two lead to sign-in`);
        if (path === "/") {
          // The homepage keeps its own header, poster, map and footer; its in-page publish card stays.
          await page.locator(".landing-poster, .landing-hero").first().waitFor();
          await page.locator("footer.site-footer").waitFor();
          await page.getByRole("link", { name: L.share, exact: true }).first().waitFor();
          assert.equal(await page.locator(".coastal-navigation").count(), 0, `${where}: no guest shell menu on the homepage`);
        }
      }
      await page.context().close();
    }
  }
});

test("HERO-21: Publish signs a guest in and lands on Upload; the header Sign in returns to its page; signed-in navigation is unchanged", { timeout: 180_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);

  // 1. Homepage on a phone: the header's Publish, the real emailed code, then Upload.
  {
    const email = `menu-home-${randomUUID()}@example.test`;
    forget(t, email);
    const page = await open(browser, "en", { width: 390, height: 844 }, true);
    await visit(page, "/");
    await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("link", { name: "Publish", exact: true }).tap();
    await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
    await requestLink(page, email);
    const mail = await mailLink(fx.inbox, app, email);
    await typeCode(page, mail.code, "/upload");
    await page.getByRole("heading", { name: "Publish a capture", exact: true }).waitFor();

    // Signed in, the app's own navigation is back and the guest menu is gone, on the homepage and in the shell pages.
    for (const path of paths) {
      await visit(page, path);
      const nav = page.getByRole("navigation", { name: "Main", exact: true });
      assert.equal(await nav.getByRole("link", { name: "Publish a capture", exact: true }).getAttribute("href"), "/upload", `${path}: member Publish a capture`);
      await nav.getByRole("link", { name: "My uploads", exact: true }).waitFor();
      await nav.getByRole("link", { name: "Settings", exact: true }).waitFor();
      await nav.getByRole("button", { name: "Sign out", exact: true }).waitFor();
      assert.equal(await page.getByRole("link", { name: /^(Publish|Sign in|BeachHero account sign in)$/ }).count(), 0, `${path}: no guest entries`);
      assert.equal(await page.locator(".coastal-navigation:visible").count(), 0, `${path}: no guest menu`);
    }
    await page.context().close();
  }

  // 2. Desktop rail, by keyboard: Tab to Publish, Enter, the code typed and sent with Enter, then Upload.
  {
    const email = `menu-rail-${randomUUID()}@example.test`;
    forget(t, email);
    const page = await open(browser, "en", { width: 1280, height: 800 });
    await visit(page, "/map");
    let focused = "";
    for (let step = 0; step < 20 && focused !== "Publish"; step++) {
      await page.keyboard.press("Tab");
      focused = await page.evaluate(() => (document.activeElement as HTMLElement).innerText?.trim() ?? "");
    }
    assert.equal(focused, "Publish", "Tab reaches Publish in the rail");
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/upload");
    const form = page.getByRole("form", { name: "Sign in with an email code" });
    await form.getByLabel("Email", { exact: true }).fill(email);
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    const mail = await mailLink(fx.inbox, app, email);
    await page.getByRole("form", { name: "Check your email" }).getByLabel("Login code").fill(mail.code);
    await page.keyboard.press("Enter");
    await page.waitForURL((url) => url.pathname === "/upload");
    await page.context().close();
  }

  // 3. The header's ordinary Sign in on the map page (Spanish label, English sign-in form) comes back to the map.
  {
    const email = `menu-map-${randomUUID()}@example.test`;
    forget(t, email);
    const page = await open(browser, "es-CR", { width: 390, height: 844 }, true);
    await visit(page, "/map");
    // The map keeps the chosen beach in its address, and Sign in brings the visitor back to exactly that.
    const account = page.getByRole("link", { name: LABELS["es-CR"].account, exact: true });
    const back = next(await account.getAttribute("href"))!;
    assert.match(back, /^\/map(\?|$)/);
    await account.tap();
    await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === back);
    await page.context().addCookies([{ name: "bh-locale", value: "en", url: fx.origin }]);
    await page.reload();
    await requestLink(page, email);
    const mail = await mailLink(fx.inbox, app, email);
    await typeCode(page, mail.code, back);
    await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("button", { name: "Sign out", exact: true }).waitFor();
    await page.context().close();
  }
});

/** Overflow, cropped or small menu targets, labels that do not grow with the text, and the menu's layout mode. */
const readMenu = (page: Page) => page.evaluate(() => {
  const doc = document.documentElement;
  const problems: string[] = [];
  if (Math.max(doc.scrollWidth, document.body.scrollWidth) > doc.clientWidth) problems.push(`page ${doc.scrollWidth} > ${doc.clientWidth}`);
  const shell = document.querySelector<HTMLElement>(".coastal-navigation");
  const nav = shell ?? document.querySelector<HTMLElement>("header.site > nav")!;
  const header = shell ? document.querySelector<HTMLElement>(".coastal-header")! : document.querySelector<HTMLElement>("header.site")!;
  const targets = [...nav.querySelectorAll<HTMLElement>("a"), ...(shell ? [header.querySelector<HTMLElement>(".coastal-account")!] : [])]
    .filter((e) => e.getClientRects().length > 0);
  const root = parseFloat(getComputedStyle(doc).fontSize);
  for (const e of targets) {
    const box = e.getBoundingClientRect();
    const name = e.innerText.trim() || e.getAttribute("aria-label");
    if (box.width < 44 || box.height < 44) problems.push(`${name} ${box.width.toFixed(0)}x${box.height.toFixed(0)}`);
    if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) problems.push(`${name} cropped`);
    if (box.left < -0.5 || box.right > doc.clientWidth + 0.5) problems.push(`${name} off the page`);
    for (const span of e.querySelectorAll<HTMLElement>("span")) {
      if (span.getClientRects().length && span.innerText.trim() && parseFloat(getComputedStyle(span).fontSize) < 0.74 * root) problems.push(`${name} label does not scale`);
    }
  }
  const boxes = targets.map((e) => e.getBoundingClientRect());
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b, j) => {
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5)
      problems.push(`${targets[i].innerText.trim()} overlaps ${targets[i + 1 + j].innerText.trim()}`);
  }));
  for (const e of header.querySelectorAll<HTMLElement>("a, button")) {
    const box = e.getBoundingClientRect();
    if (e.getClientRects().length && (box.left < -0.5 || box.right > doc.clientWidth + 0.5)) problems.push(`header ${e.innerText.trim() || e.getAttribute("aria-label")} off the page`);
  }
  const navBox = nav.getBoundingClientRect();
  const links = [...nav.querySelectorAll<HTMLElement>("a")].map((a) => a.getBoundingClientRect());
  const publish = nav.querySelector<HTMLElement>(".coastal-publish, .site-landing-publish")!.getBoundingClientRect();
  const mode = !shell ? "landing" : getComputedStyle(shell).position === "fixed" ? "bar"
    : links.every((box, i) => i === 0 || box.top >= links[i - 1].bottom - 0.5) && navBox.left < 1 && navBox.height > navBox.width ? "rail" : "tabs";
  return { problems, mode, navBox: { left: navBox.left, top: navBox.top, bottom: navBox.bottom, right: navBox.right, width: navBox.width },
    publish: { right: publish.right, top: publish.top }, view: { width: doc.clientWidth, height: innerHeight },
    headerBottom: header.getBoundingClientRect().bottom, rows: new Set(links.map((box) => Math.round(box.top))).size };
});

test("HERO-21: 320 px with a classic scrollbar and 200% text, and every breakpoint: the menu fits, reads and keeps 44 px targets", { timeout: 600_000 }, async (t) => {
  const classic = await launchTestBrowser(t, { scrollbars: true });
  const touch = await launchTestBrowser(t);
  const widths = [320, 360, 390, 430, 600, 699, 700, 768, 820, 1024, 1099, 1100, 1280];
  const expected = (width: number) => (width < 700 ? "bar" : width < 1100 ? "tabs" : "rail");
  for (const [kind, browser] of [["classic", classic], ["touch", touch]] as const) {
    for (const locale of ["en", "es-CR"] as const) for (const scale of [100, 200]) {
      const page = await open(browser, locale, { width: 320, height: 700 }, kind === "touch");
      for (const width of widths) {
        await page.setViewportSize({ width, height: 700 });
        for (const path of paths) {
          await visit(page, path, scale);
          const where = `${path} ${width}px ${kind} ${scale}% (${locale})`;
          const menu = await readMenu(page);
          assert.deepEqual(menu.problems, [], where);
          if (path === "/") continue;
          assert.equal(menu.mode, expected(width), `${where}: menu layout`);
          if (menu.mode === "bar") {
            assert.ok(Math.abs(menu.navBox.bottom - menu.view.height) < 1, `${where}: the bar sits at the bottom`);
            assert.ok(menu.navBox.top > menu.view.height / 2, `${where}: the bar leaves the top half to the page (${menu.navBox.top})`);
          }
          if (menu.mode === "tabs") {
            assert.ok(menu.navBox.top >= menu.headerBottom - 0.5, `${where}: the tab row sits under the header`);
            assert.ok(menu.view.width - menu.publish.right < 40, `${where}: Publish closes the tab row`);
          }
          if (menu.mode === "rail") assert.ok(menu.navBox.width <= 210, `${where}: a narrow rail (${menu.navBox.width})`);
          // At 100% text a phone keeps the four tabs on one row; only large text pairs them up.
          if (menu.mode === "bar" && scale === 100) assert.equal(menu.rows, 1, `${where}: one row of tabs`);
        }
      }
      await page.context().close();
    }
  }
});

test("HERO-21: Tab reaches the menu in order with a drawn focus ring, fully in view", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t, { scrollbars: true });
  for (const locale of ["en", "es-CR"] as const) {
    const L = LABELS[locale];
    for (const [width, scale] of [[320, 200], [390, 100], [820, 100], [1280, 100]] as const) {
      const page = await open(browser, locale, { width, height: 720 });
      for (const path of ["/", "/gallery", "/map"]) {
        await visit(page, path, scale);
        const where = `${path} ${width}px ${scale}% (${locale})`;
        const stops: { name: string; outline: string; width: number; inView: boolean; covered: boolean; box: string; menu: boolean }[] = [];
        for (let step = 0; step < 16; step++) {
          await page.keyboard.press("Tab");
          stops.push(await page.evaluate(() => {
            const e = document.activeElement as HTMLElement;
            const box = e.getBoundingClientRect();
            const style = getComputedStyle(e);
            const spread = parseFloat(style.outlineWidth) + Math.max(0, parseFloat(style.outlineOffset));
            // Nothing (the fixed bar included) is drawn over the focused control's centre.
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { name: e.getAttribute("aria-label") ?? e.innerText.trim(), outline: style.outlineStyle, width: parseFloat(style.outlineWidth),
              inView: box.top - spread >= 0 && box.bottom + spread <= innerHeight && box.left - spread >= 0 && box.right + spread <= document.documentElement.clientWidth,
              covered: !(hit && (e === hit || e.contains(hit))), menu: Boolean(e.closest("nav") || e.matches(".coastal-account")), box: `${e.outerHTML.slice(0, 80)} ${[box.left, box.top, box.right, box.bottom].map(Math.round)} in ${document.documentElement.clientWidth}x${innerHeight}` };
          }));
        }
        const names = stops.map(({ name }) => name);
        const publish = names.indexOf(L.publish), signIn = names.indexOf(signInFor(path, locale));
        assert.ok(publish >= 0 && signIn >= 0, `${where}: Tab reaches Publish and Sign in (${names.join(" | ")})`);
        // The homepage header lists Sign in after Publish; the shell header's Sign in comes before its menu.
        assert.ok(path === "/" ? signIn === publish + 1 : signIn < publish, `${where}: order ${names.join(" | ")}`);
        for (const stop of stops.slice(0, Math.max(publish, signIn) + 1)) {
          assert.ok(stop.outline === "solid" && stop.width >= 2, `${where}: ${stop.name} focus ring drawn`);
          // (the menu and the header Sign in; the homepage logo's 7 px ring is cut 2 px at the very top at 200%, before HERO-21)
          if (stop.menu) assert.ok(stop.inView && !stop.covered, `${where}: ${stop.name} focused fully in view (${stop.box}${stop.covered ? ", covered" : ""})`);
        }
      }
      await page.context().close();
    }
  }
});

// WCAG 1.4.3 / 1.4.11 on the rendered colours (not the CSS source): label text 4.5:1, icons, outlines and the focus
// ring 3:1 against what is really behind them, in each layout and on hover; Publish is seafoam with ink.
test("HERO-21: the menu's rendered Coastal colours keep readable contrast in every reviewed state", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const ratio = ([r1, g1, b1]: number[], [r2, g2, b2]: number[]) => {
    const lum = (r: number, g: number, b: number) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const [a, b] = [lum(r1, g1, b1), lum(r2, g2, b2)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  const report: string[] = [];
  for (const [label, path, width, scale] of [["home phone", "/", 390, 100], ["home desktop", "/", 1280, 100], ["gallery phone", "/gallery", 390, 100],
    ["gallery phone two rows", "/gallery", 320, 200], ["map tablet", "/map", 820, 100], ["gallery desktop", "/gallery", 1280, 100]] as const) {
    const page = await open(browser, "en", { width, height: 800 });
    await visit(page, path, scale);
    for (const state of ["rest", "hover", "focus"] as const) {
      const publish = page.locator(".coastal-navigation .coastal-publish:visible, header.site .site-landing-publish:visible");
      if (state === "hover") await publish.hover();
      if (state === "focus") { await page.mouse.move(0, 0); await publish.focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab"); }
      const pairs = await page.evaluate(() => {
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        const rgba = (colour: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = colour; ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
        /** The colour really behind `e`: its own and its ancestors' backgrounds, blended down to the first opaque one. */
        const behind = (e: Element | null, own = true): number[] => {
          const layers: number[][] = [];
          for (let node = own ? e : e?.parentElement ?? null; node; node = node.parentElement) {
            const c = rgba(getComputedStyle(node).backgroundColor);
            if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
          }
          return layers.reduceRight((under, [r, g, b, a]) => [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)], [255, 255, 255]);
        };
        const shell = document.querySelector<HTMLElement>(".coastal-navigation");
        const nav = shell ?? document.querySelector<HTMLElement>("header.site > nav")!;
        const out: { what: string; fg: number[]; bg: number[]; min: number; raw?: string }[] = [];
        for (const a of nav.querySelectorAll<HTMLElement>("a")) {
          const name = a.innerText.trim();
          const style = getComputedStyle(a);
          out.push({ what: `${name} label`, fg: rgba(style.color), bg: behind(a), min: 4.5 });
          const icon = [...a.querySelectorAll<SVGElement>("svg")].find((s) => s.getClientRects().length);
          if (icon) out.push({ what: `${name} icon`, fg: rgba(getComputedStyle(icon).color), bg: behind(icon.parentElement), min: 3 });
          const disc = a.querySelector<HTMLElement>(".coastal-publish-disc");
          const edge = parseFloat(style.borderTopWidth) > 0 && rgba(style.borderTopColor)[3] > 0 ? a
            : disc && disc.getClientRects().length && parseFloat(getComputedStyle(disc).borderTopWidth) > 0 ? disc : null;
          if (a.matches(".coastal-publish, .site-landing-publish")) {
            // On a one-row phone bar the seafoam is the disc above the label; elsewhere it is the whole button.
            const discFilled = disc && disc.getClientRects().length > 0 && rgba(getComputedStyle(disc).backgroundColor)[3] > 0;
            out.push({ what: "Publish fill", fg: [], bg: [], min: 0, raw: getComputedStyle(discFilled ? disc : a).backgroundColor });
            if (edge) out.push({ what: "Publish outline", fg: rgba(getComputedStyle(edge).borderTopColor), bg: behind(a, false), min: 3 });
          }
          if (a.matches(":focus-visible")) out.push({ what: `${name} focus ring`, fg: rgba(style.outlineColor), bg: behind(a, false), min: 3 });
        }
        return out;
      });
      for (const pair of pairs) {
        const where = `${label} ${state}: ${pair.what}`;
        if (pair.raw) {
          if (state === "rest") assert.equal(pair.raw, SEAFOAM, `${where} is seafoam`);
          report.push(`${where} = ${pair.raw}`);
          continue;
        }
        const value = ratio(pair.fg, pair.bg);
        report.push(`${where} ${value.toFixed(2)}:1 (rgb(${pair.fg.slice(0, 3).map(Math.round)}) on rgb(${pair.bg.map(Math.round)}))`);
        assert.ok(value >= pair.min, `${where} ${value.toFixed(2)}:1 < ${pair.min}:1`);
      }
      if (state === "focus") assert.ok(pairs.some(({ what }) => what.endsWith("focus ring")), `${label}: Publish shows a focus ring`);
      const current = page.locator(".coastal-navigation a[aria-current]");
      if (state === "rest" && await current.count()) {
        const [text, icon] = await current.evaluate((a) => [getComputedStyle(a).color, getComputedStyle(a.querySelector("svg")!).color]);
        assert.equal(icon, text, `${label}: the current tab's icon is drawn in its label colour`);
        assert.equal(text, INK, `${label}: the current tab is ink`);
      }
    }
    await page.context().close();
  }
  t.diagnostic(report.join("\n"));
});

// WCAG 1.4.11 in Windows-style forced colours (Chromium emulation, dark and light): the current tab's icon and the
// Publish icon must follow the system colours like their labels, not keep the Coastal ink, which on a black Canvas is
// 1.58:1. Measured on the drawn pixels: each icon is screenshotted and its strongest stroke pixel compared with the
// most common pixel of the same crop (the surface behind it), so the result is what a person sees, not the CSS.
test("HERO-21: in dark and light forced colours the current tab and Publish icons stay visible (3:1 drawn)", { timeout: 300_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const report: string[] = [], failures: string[] = [];
  for (const scheme of ["dark", "light"] as const) for (const locale of ["en", "es-CR"] as const) for (const width of [320, 820, 1280]) {
    const page = await open(browser, locale, { width, height: 720 });
    await page.emulateMedia({ forcedColors: "active", colorScheme: scheme });
    for (const [path, current] of [["/gallery", "/gallery"], ["/map", "/map"]] as const) {
      await visit(page, path);
      const icons = await page.evaluate((current) => {
        const nav = document.querySelector(".coastal-navigation")!;
        const active = [...nav.querySelectorAll<HTMLAnchorElement>("a[aria-current]")]
          .filter((a) => new URL(a.href).pathname === current);
        const publish = nav.querySelector<HTMLAnchorElement>(".coastal-publish")!;
        return [...active, publish].map((a) => {
          const svg = [...a.querySelectorAll<SVGElement>("svg")].find((s) => s.getClientRects().length)!;
          const b = svg.getBoundingClientRect();
          return { name: a.innerText.trim(), label: getComputedStyle(a).color, stroke: getComputedStyle(svg.querySelector("path")!).stroke,
            box: { x: Math.floor(b.left) - 1, y: Math.floor(b.top) - 1, width: Math.ceil(b.width) + 2, height: Math.ceil(b.height) + 2 } };
        });
      }, current);
      assert.equal(icons.length, 2, `${path} ${width}px ${scheme} (${locale}): the current tab and Publish`);
      for (const icon of icons) {
        const png = (await page.screenshot({ clip: icon.box })).toString("base64");
        const drawn = await page.evaluate(async (src) => {
          const img = new Image(); img.src = `data:image/png;base64,${src}`; await img.decode();
          const canvas = document.createElement("canvas"); canvas.width = img.width; canvas.height = img.height;
          const ctx = canvas.getContext("2d", { willReadFrequently: true })!; ctx.drawImage(img, 0, 0);
          const data = ctx.getImageData(0, 0, img.width, img.height).data;
          const lum = (r: number, g: number, b: number) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
          const counts = new Map<string, number>();
          for (let i = 0; i < data.length; i += 4) { const k = `${data[i]},${data[i + 1]},${data[i + 2]}`; counts.set(k, (counts.get(k) ?? 0) + 1); }
          const surface = [...counts].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number);
          const ls = lum(surface[0], surface[1], surface[2]);
          let best = 1, at = surface;
          for (let i = 0; i < data.length; i += 4) {
            const l = lum(data[i], data[i + 1], data[i + 2]);
            const r = (Math.max(l, ls) + 0.05) / (Math.min(l, ls) + 0.05);
            if (r > best) { best = r; at = [data[i], data[i + 1], data[i + 2]]; }
          }
          return { ratio: best, stroke: `rgb(${at.join(", ")})`, surface: `rgb(${surface.join(", ")})` };
        }, png);
        const where = `${path} ${width}px forced ${scheme} (${locale}): ${icon.name} icon`;
        report.push(`${where} ${drawn.ratio.toFixed(2)}:1 drawn ${drawn.stroke} on ${drawn.surface}; CSS stroke ${icon.stroke}, label ${icon.label}`);
        if (drawn.ratio < 3) failures.push(`${where} ${drawn.ratio.toFixed(2)}:1 < 3:1 (${drawn.stroke} on ${drawn.surface})`);
        if (icon.stroke !== icon.label) failures.push(`${where} stroke ${icon.stroke} is not its label's system colour ${icon.label}`);
      }
    }
    await page.context().close();
  }
  t.diagnostic(report.join("\n"));
  assert.equal(report.length, 2 * 2 * 3 * 2 * 2, "every scheme, language, width, page and icon was measured");
  assert.deepEqual(failures, [], `${failures.length} forced-colour icon failures`);
});
