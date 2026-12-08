// HERO-16 shared site footer: the approved logo at its own proportions, the localized Privacy link and
// BeachHero's Instagram (@beachheroapp) with a translated accessible name. The same footer on a public profile,
// the landing page, the gallery and the privacy page, at 390, 768 and 1280 px in English and Costa Rican Spanish,
// with no sideways scrolling and every link at least 44 px. Set PROFILE_EVIDENCE_DIR to also save screenshots.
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
