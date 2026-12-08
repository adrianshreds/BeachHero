// HERO-16 shared site footer: the approved logo at its own proportions, the localized Privacy link and
// BeachHero's Instagram (@beachheroapp) with a translated accessible name. The same footer on a public profile,
// the landing page, the gallery and the privacy page, at 390, 768 and 1280 px in English and Costa Rican Spanish,
// with no sideways scrolling and every link at least 44 px. On short phone screens, at normal and double text, a
// footer link that Tab or Shift+Tab scrolls into view shows its whole focus ring, clear of the screen edge and the fixed bar.
// Set PROFILE_EVIDENCE_DIR to also save screenshots.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { INSTAGRAM_HANDLE, INSTAGRAM_URL } from "../src/lib/contact.ts";
import { translations } from "../src/lib/i18n/messages.ts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { assertNoOverflow, launchTestBrowser, localUrl } from "./lib/browser-harness.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function screenshot(page: Page, name: string) {
  const dir = process.env.PROFILE_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.evaluate(() => {
    const label = document.createElement("div");
    label.textContent = "Sample data · synthetic fixture (HERO-16 footer, local preview)";
    label.setAttribute("style", "display:block;width:max-content;margin:8px auto 16px;padding:4px 8px;border-radius:8px;"
      + "background:#1f323b;color:#fbfcfa;font:600 12px/1.4 Geist,system-ui,sans-serif");
    document.body.append(label);
  });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

test("HERO-16: one shared footer with the logo, Privacy and Instagram on every page, in both languages", { timeout: 300_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("hero16-footer");
  const username = `foot${Date.now().toString(36)}`;
  assert.equal((await fx.as(owner).rpc("save_public_profile", { p_username: username, p_bio: "Sample data: synthetic surfer" })).data, "saved");
  await fx.published(owner, { kind: "clip", beach: "uvita", capturedOn: "2026-11-20", caption: "Sample footer clip" });

  const pages = [["profile", `/u/${username}`], ["landing", "/"], ["gallery", "/gallery"], ["privacy", "/privacy"]] as const;
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    for (const width of [390, 768, 1280]) {
      const touch = width < 900;
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "en-US", isMobile: touch, hasTouch: touch });
      await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      let first: string | null = null;
      for (const [name, path] of pages) {
        const label = `${name} at ${width}px (${locale})`;
        await page.goto(app + path);
        await page.evaluate(() => document.fonts.ready);
        const footer = page.locator("footer.site-footer");
        await footer.waitFor();
        assert.equal(await page.locator("footer").count(), 1, `${label}: one footer`);

        // The approved 512 × 84 rendition, drawn at its own proportions.
        const logo = footer.getByRole("img", { name: "BeachHero", exact: true });
        const size = await logo.evaluate((image: HTMLImageElement) => ({
          complete: image.complete, natural: [image.naturalWidth, image.naturalHeight],
          drawn: [image.getBoundingClientRect().width, image.getBoundingClientRect().height], src: image.getAttribute("src") }));
        assert.equal(size.src, "/coastal/beachhero-logo.png", label);
        assert.ok(size.complete, `${label}: logo loaded`);
        assert.deepEqual(size.natural, [512, 84], label);
        assert.ok(Math.abs(size.drawn[0] / size.drawn[1] - 512 / 84) < 0.05, `${label}: logo ratio ${size.drawn}`);

        const privacy = footer.getByRole("link", { name: tr("privacy"), exact: true });
        assert.equal(await privacy.getAttribute("href"), "/privacy", label);
        const instagram = footer.getByRole("link", {
          name: new RegExp(`^${escape(tr("footerInstagram"))}\\s+@${INSTAGRAM_HANDLE}\\s+${escape(tr("profileOpensNewTab"))}$`) });
        assert.equal(await instagram.getAttribute("href"), INSTAGRAM_URL, label);
        assert.equal(await instagram.getAttribute("target"), "_blank", label);
        assert.match((await instagram.getAttribute("rel")) ?? "", /\bnoopener\b/, label);
        assert.deepEqual(await instagram.locator(":scope > span:not(.visually-hidden)").allInnerTexts(), [`@${INSTAGRAM_HANDLE}`], `${label}: visible text`);
        assert.equal(await footer.getByRole("link").count(), 2, `${label}: only Privacy and Instagram`);
        for (const link of [privacy, instagram]) {
          const box = await link.boundingBox();
          assert.ok(box && box.width >= 44 && box.height >= 44, `${label}: link at least 44 px (${JSON.stringify(box)})`);
        }
        // Compact: the logo and links take little room. Below them, phone pages keep their room for the fixed navigation.
        const content = await footer.evaluate((element) => {
          const boxes = [...element.children].map((child) => child.getBoundingClientRect());
          return Math.max(...boxes.map((box) => box.bottom)) - Math.min(...boxes.map((box) => box.top));
        });
        assert.ok(content <= (width < 700 ? 100 : 60), `${label}: compact footer content (${content}px)`);
        await assertNoOverflow(page);

        // Same footer markup on every page for this language.
        const markup = await footer.evaluate((element) => element.outerHTML);
        if (first === null) first = markup;
        else assert.equal(markup, first, `${label}: same footer as the profile`);

        if (name === "profile" || name === "privacy") await screenshot(page, `footer-${name}-${locale === "en" ? "en" : "es"}-${width}`);
      }
      await context.close();
    }
  }
});

test("HERO-16: Tab and Shift+Tab into the footer on short screens keep the whole focus ring visible", { timeout: 300_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("hero16-footer-focus");
  const username = `focus${Date.now().toString(36)}`;
  assert.equal((await fx.as(owner).rpc("save_public_profile", { p_username: username, p_bio: "Sample data: synthetic surfer" })).data, "saved");
  for (const locale of ["en", "es-CR"] as const) {
    for (const [width, height] of [[320, 568], [390, 500]]) {
      // Touch (overlay scrollbar) and a classic scrollbar, at normal and double text.
      for (const touch of [true, false]) for (const scale of [100, 200]) {
        const context = await browser.newContext({ viewport: { width, height }, locale: "en-US", isMobile: touch, hasTouch: touch });
        await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
        const page = await context.newPage();
        page.setDefaultTimeout(8_000);
        for (const path of ["/", "/map", `/u/${username}`, "/privacy"]) {
          const label = `${path} ${width}x${height} ${touch ? "touch" : "classic"} ${scale}% (${locale})`;
          await page.goto(app + path);
          await page.locator("footer.site-footer").waitFor();
          if (scale !== 100) await page.addStyleTag({ content: `html { font-size: ${scale}% !important; }` });
          await page.evaluate(() => document.fonts.ready);
          for (const [index, href] of (["/privacy", INSTAGRAM_URL] as const).entries()) {
            // Focus what comes just before the link and leave the link a few pixels short of fully in view, as when
            // Tab walks down a page: Chromium then scrolls only as far as it must, which is where the ring clipped.
            await page.evaluate((index) => {
              const footer = document.querySelector<HTMLElement>("footer.site-footer")!;
              const links = [...footer.querySelectorAll<HTMLElement>("a[href]")];
              const previous = index === 0 ? footer : links[index - 1];
              if (index === 0) footer.tabIndex = -1;
              previous.focus({ preventScroll: true });
              if (index === 0) footer.removeAttribute("tabindex");
              const bar = document.querySelector(".coastal-navigation");
              const barBox = bar && getComputedStyle(bar).position === "fixed" ? bar.getBoundingClientRect() : null;
              const floor = barBox && barBox.height > 0 && barBox.top > window.innerHeight / 2 ? barBox.top : document.documentElement.clientHeight;
              window.scrollBy({ top: links[index].getBoundingClientRect().bottom - floor - 2, behavior: "instant" });
            }, index);
            await page.keyboard.press("Tab");
            const ring = await page.evaluate(() => {
              const link = document.activeElement as HTMLElement;
              const box = link.getBoundingClientRect();
              const style = getComputedStyle(link);
              const spread = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
              // The fixed phone bar, when it sits at the bottom, is the lowest place a ring may reach.
              const bar = document.querySelector(".coastal-navigation");
              const barBox = bar && getComputedStyle(bar).position === "fixed" ? bar.getBoundingClientRect() : null;
              const floor = barBox && barBox.height > 0 && barBox.top > window.innerHeight / 2 ? barBox.top : document.documentElement.clientHeight;
              return { href: link.getAttribute("href"), footer: Boolean(link.closest("footer.site-footer")),
                spread, top: box.top - spread, bottom: box.bottom + spread, floor };
            });
            assert.ok(ring.footer && ring.href === href, `${label}: focus on ${href} (${ring.href})`);
            assert.ok(ring.spread >= 6, `${label}: focus ring drawn (${ring.spread}px)`);
            assert.ok(ring.top >= 0 && ring.bottom <= ring.floor,
              `${label}: ${href} ring ${ring.top.toFixed(2)}..${ring.bottom.toFixed(2)} must fit in 0..${ring.floor.toFixed(2)}`);
          }
          // Shift+Tab walking up: focus what comes just after the link (Instagram, or a temporary stop after the last
          // link) and leave the link a few pixels above the top of the screen.
          for (const [index, href] of (["/privacy", INSTAGRAM_URL] as const).entries()) {
            await page.evaluate((index) => {
              const footer = document.querySelector<HTMLElement>("footer.site-footer")!;
              const links = [...footer.querySelectorAll<HTMLElement>("a[href]")];
              let next = links[index + 1];
              if (!next) {
                next = document.createElement("span");
                next.id = "bh-test-stop";
                next.tabIndex = 0;
                links[index].after(next);
              }
              next.focus({ preventScroll: true });
              window.scrollBy({ top: links[index].getBoundingClientRect().top + 2, behavior: "instant" });
            }, index);
            await page.keyboard.press("Shift+Tab");
            const ring = await page.evaluate(() => {
              document.getElementById("bh-test-stop")?.remove();
              const link = document.activeElement as HTMLElement;
              const box = link.getBoundingClientRect();
              const style = getComputedStyle(link);
              const spread = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
              const bar = document.querySelector(".coastal-navigation");
              const barBox = bar && getComputedStyle(bar).position === "fixed" ? bar.getBoundingClientRect() : null;
              const floor = barBox && barBox.height > 0 && barBox.top > window.innerHeight / 2 ? barBox.top : document.documentElement.clientHeight;
              return { href: link.getAttribute("href"), footer: Boolean(link.closest("footer.site-footer")),
                spread, top: box.top - spread, bottom: box.bottom + spread, floor };
            });
            assert.ok(ring.footer && ring.href === href, `${label}: Shift+Tab focus on ${href} (${ring.href})`);
            assert.ok(ring.spread >= 6, `${label}: Shift+Tab focus ring drawn (${ring.spread}px)`);
            assert.ok(ring.top >= 0 && ring.bottom <= ring.floor,
              `${label}: Shift+Tab ${href} ring ${ring.top.toFixed(2)}..${ring.bottom.toFixed(2)} must fit in 0..${ring.floor.toFixed(2)}`);
          }
          if (path === "/" && touch && scale === 200 && locale === "en") await screenshotViewport(page, `footer-focus-${width}x${height}-200-home`);
        }
        await context.close();
      }
    }
  }
});

async function screenshotViewport(page: Page, name: string) {
  const dir = process.env.PROFILE_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`) });
}
