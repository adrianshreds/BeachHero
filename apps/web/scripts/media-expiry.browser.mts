// Published media expiry in a phone browser (375 and 390 px, English and Costa Rican Spanish): the notices on
// /upload and /me, the removal date on every published item, "available until" and the right download hint for
// a guest, a signed-in visitor and the owner, "being removed" once the date has passed, and the generic page for
// an expired id. The date shown is the Costa Rica calendar day. The clock is moved by setting rows back in time.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { translations } from "../src/lib/i18n/messages.ts";
import { formatExpiryDate } from "../src/lib/media/expiry.ts";
import { PUBLISHED_RETENTION_DAYS } from "../src/lib/media/rules.ts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";
import { assertNoOverflow, launchTestBrowser, localUrl } from "./lib/browser-harness.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

async function phone(browser: Browser, width: number, locale: "en" | "es-CR", app: string, account?: Account): Promise<Page> {
  const options = { viewport: { width, height: 844 }, locale: "en-US", isMobile: true, hasTouch: true };
  const context = account ? await fx.signedInContext(browser, account, options) : await browser.newContext(options);
  await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  return page;
}

/** A paragraph whose whole text (the date sits in a <time>) is exactly this. */
const paragraph = (page: Page, text: string) => page.locator("p").filter({ hasText: text }).first();

test("expiry dates and notices at phone widths in English and Spanish; an expired id shows the generic page", { timeout: 240_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("expiry-browser-owner");
  const viewer = await fx.account("expiry-browser-viewer");
  const live = await fx.published(owner, { kind: "clip", beach: "uvita", capturedOn: "2025-12-04", caption: "Synthetic expiring clip" });
  const livePhoto = await fx.published(owner, { kind: "photo", beach: "uvita", capturedOn: "2025-12-04", caption: "Synthetic expiring photo" });
  const expired = await fx.published(owner, { kind: "photo", beach: "uvita", capturedOn: "2025-12-04", caption: "Synthetic expired photo" });
  await fx.operator.query("update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = $1", [expired.id]);
  const { rows: [{ expires_at }] } = await fx.operator.query<{ expires_at: Date }>("select expires_at from public.media where id = $1", [live.id]);
  // The page must show the Costa Rica day, whatever zone the server or this machine runs in.
  const costaRicaDay = new Date(expires_at.getTime() - 1).toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });
  assert.equal(costaRicaDay, new Date(expires_at.getTime() - 1 - 6 * 3_600_000).toISOString().slice(0, 10));

  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    const date = formatExpiryDate(expires_at.toISOString(), locale)!;
    for (const width of [375, 390]) {
      const label = `${width}px ${locale}`;

      const guest = await phone(browser, width, locale, app);
      for (const item of [live, livePhoto]) {
        await guest.goto(`${app}/media/${item.id}`, { waitUntil: "networkidle" });
        await paragraph(guest, tr("availableUntil", { date })).waitFor();
        await paragraph(guest, tr("keepGuest", { date })).waitFor();
        assert.equal(await guest.locator(`time[datetime="${costaRicaDay}"]`).count(), 2, `${label}: the date is marked up as the Costa Rica day`);
        await assertNoOverflow(guest);
      }
      const missing = await guest.goto(`${app}/media/${expired.id}`, { waitUntil: "networkidle" });
      assert.equal(missing?.status(), 404, label);
      await guest.getByRole("heading", { name: tr("captureUnavailable") }).waitFor();
      await paragraph(guest, tr("captureUnavailableHelp", { days: PUBLISHED_RETENTION_DAYS })).waitFor();
      assert.equal(await guest.locator("video, img[src*='/api/media/']").count(), 0);
      await assertNoOverflow(guest);
      await guest.context().close();

      const visitor = await phone(browser, width, locale, app, viewer);
      await visitor.goto(`${app}/media/${live.id}`, { waitUntil: "networkidle" });
      await paragraph(visitor, tr("availableUntil", { date })).waitFor();
      await paragraph(visitor, tr("keepSignedIn", { date })).waitFor();
      assert.equal(await paragraph(visitor, tr("keepGuest", { date })).count(), 0, `${label}: no sign-in hint when signed in`);
      await assertNoOverflow(visitor);
      assert.equal((await visitor.goto(`${app}/media/${expired.id}`))?.status(), 404, `${label}: a visitor learns nothing about an expired id`);
      await visitor.context().close();

      const mine = await phone(browser, width, locale, app, owner);
      await mine.goto(`${app}/media/${live.id}`, { waitUntil: "networkidle" });
      await paragraph(mine, tr("removedOn", { date })).waitFor();
      await assertNoOverflow(mine);
      await mine.goto(`${app}/media/${expired.id}`, { waitUntil: "networkidle" });
      await mine.getByRole("heading", { name: tr("beingRemoved") }).waitFor();
      assert.equal(await mine.locator("video, img[src*='/api/media/'], a[href*='download=1']").count(), 0, `${label}: nothing to play or download`);
      await assertNoOverflow(mine);
      await mine.goto(`${app}/me`, { waitUntil: "networkidle" });
      await paragraph(mine, tr("publishedExpiryNotice", { days: PUBLISHED_RETENTION_DAYS })).waitFor();
      assert.equal(await mine.locator("li p").filter({ hasText: tr("removedOn", { date }) }).count(), 2, `${label}: every live published item shows its date`);
      await mine.locator(".badge", { hasText: tr("beingRemoved") }).waitFor();
      await assertNoOverflow(mine);
      await mine.goto(`${app}/upload`, { waitUntil: "networkidle" });
      await paragraph(mine, tr("publishedExpiryNotice", { days: PUBLISHED_RETENTION_DAYS })).waitFor();
      await assertNoOverflow(mine);
      await mine.goto(`${app}/privacy`, { waitUntil: "networkidle" });
      await mine.getByText(tr("privacyPublishedBody", { publishedDays: PUBLISHED_RETENTION_DAYS })).waitFor();
      await mine.context().close();
    }
  }
});
