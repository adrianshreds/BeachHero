// The new app on a database from before the catalogue migration, then the same running app after the
// migration is applied (20261215000000_catalogue_beaches.sql): before, the 54 spots are reference places and
// every picker keeps the five; after, a signed-in person publishes a clip and a photo at new beaches through the
// Upload page, and a guest finds and plays them from the gallery and the homepage. Both locales.
// Disposable PostgreSQL and local files, synthetic accounts and media only; the map is the local fake.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { migrate, migrationsDirectory } from "./db-migrate.mts";
import { translations } from "../src/lib/i18n/messages.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";
import { clipUrl, DESKTOP, discovery, listBeach, mapFrame, openDiscovery, PHONE, preview } from "./lib/home-map-page.mts";

const MIGRATION = "20261215000000_catalogue_beaches.sql";
// Applied after it, as the full set does: Playa Hermosa - Osa Peninsula joins the featured beaches with check-ins.
const HERMOSA_MIGRATION = "20261216000000_playa_hermosa_osa_check_in.sql";
const HERMOSA = "playa-hermosa-osa-peninsula-r14207463";
const NOSARA = { id: "playa-nosara-w411846810", name: "Nosara" };
const BURICA = { id: "punta-burica-n7567875499", name: "Punta Burica" };
const DATE = "2000-03-02";
const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const CLIP = fileURLToPath(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
type Locale = "en" | "es-CR";
const prefix = join(mkdtempSync(join(tmpdir(), "bh-catalogue-browser-")), "migrations") + "/";

let fx: BrowserStack;
before(async () => {
  mkdirSync(prefix);
  for (const file of readdirSync(migrationsDirectory).filter((name) => /^\d{14}_.*\.sql$/.test(name) && name < MIGRATION)) {
    copyFileSync(join(migrationsDirectory, file), join(prefix, file));
  }
  fx = await startBrowserStack({ migrations: prefix });
});
after(async () => {
  await fx?.stop();
  rmSync(join(prefix, ".."), { recursive: true, force: true });
});

const withLocale = async (context: BrowserContext, locale: Locale) => {
  await context.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return page;
};
/** The beach picker's choices, without the "choose a beach" placeholder. */
const choices = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true }).locator("option:not([value=''])")
  .evaluateAll((options) => options.map((option) => ({ id: (option as HTMLOptionElement).value, name: option.textContent ?? "" })));

async function pickers(browser: Browser, owner: Account, locale: Locale) {
  const tr = translations(locale);
  const signedIn = await fx.signedInContext(browser, owner, { viewport: DESKTOP });
  const guest = await browser.newContext({ viewport: DESKTOP });
  try {
    const upload = await withLocale(signedIn, locale);
    assert.equal((await upload.goto(fx.origin + "/upload"))?.status(), 200);
    const gallery = await withLocale(guest, locale);
    assert.equal((await gallery.goto(fx.origin + "/gallery"))?.status(), 200);
    return { upload: await choices(upload, tr("beach")), gallery: await choices(gallery, tr("beach")) };
  } finally {
    await signedIn.close();
    await guest.close();
  }
}

async function publishThroughUpload(browser: Browser, owner: Account, locale: Locale, file: string, beach: typeof NOSARA, caption: string) {
  const tr = translations(locale);
  const context = await fx.signedInContext(browser, owner, locale === "en" ? { viewport: DESKTOP }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await withLocale(context, locale);
    await page.goto(fx.origin + "/upload", { waitUntil: "networkidle" });
    await page.getByLabel(tr("fileLabel"), { exact: true }).setInputFiles(file);
    await page.getByRole("combobox", { name: tr("beach"), exact: true }).selectOption({ label: beach.name });
    await page.locator("input[name=date]").fill(DATE);
    await page.getByLabel(tr("optionalCaption"), { exact: true }).fill(caption);
    const submit = page.locator("form:has(input[name=file]) button[type=submit]");
    if (locale === "en") await submit.click(); else await submit.tap();
    const view = page.locator("#upload-status[role=status]").getByRole("link", { name: tr("viewPublished") });
    await view.waitFor({ timeout: 60_000 });
    const href = await view.getAttribute("href");
    assert.match(href ?? "", /^\/media\/[\da-f-]{36}$/);
    const id = href!.slice("/media/".length);
    const stored = await fx.operator.query("select beach_id, status, captured_on::text from public.media where id = $1", [id]);
    assert.deepEqual(stored.rows, [{ beach_id: beach.id, status: "published", captured_on: DATE }]);
    return id;
  } finally {
    await context.close();
  }
}

test("catalogue beaches: the new app on the old database, then the migration applied under it", { timeout: 400_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("catalogue-browser-owner");
  const fan = await fx.account("catalogue-browser-fan");
  const five = ["dominical", "pavones", "santa-teresa", "tamarindo", "uvita"];

  await t.test("before the migration: spots are reference places and the pickers keep the five", async () => {
    for (const locale of ["en", "es-CR"] as const) {
      const tr = translations(locale);
      const { upload, gallery } = await pickers(browser, owner, locale);
      assert.deepEqual(upload.map(({ id }) => id).sort(), five);
      assert.deepEqual(gallery.map(({ id }) => id).sort(), five);
      const { page, app, clips, context } = await openDiscovery(browser, locale === "en" ? DESKTOP : PHONE, locale);
      try {
        await page.goto(app);
        await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
        assert.equal(await discovery(page).locator("nav button[data-beach]").count(), 5 + SURF_SPOTS.length);
        const row = listBeach(page, NOSARA.id);
        assert.equal(await row.locator("span:last-child").textContent(), tr("spotNoClips"));
        await row.press("Enter");
        const panel = preview(page);
        await panel.getByRole("heading", { name: NOSARA.name }).waitFor();
        assert.equal(await panel.getAttribute("data-preview-kind"), "reference");
        await panel.getByText(tr("spotNoClips"), { exact: true }).waitFor();
        assert.equal(await panel.getByRole("link", { name: tr("landingFindBeachFootage") }).count(), 0, "no gallery for a place that is not a beach yet");
        assert.equal(await panel.getByRole("button", { name: tr("landingPlayNearbyClip") }).count(), 0);
        assert.deepEqual(clips, []);
      } finally {
        await context.close();
      }
      const guest = await browser.newContext({ viewport: DESKTOP });
      const page2 = await withLocale(guest, locale);
      await page2.goto(`${fx.origin}/gallery?beach=${NOSARA.id}&date=${DATE}`);
      await page2.getByRole("alert").filter({ hasText: tr("beachFromList") }).waitFor();
      await guest.close();
    }
  });

  await t.test("the migration applies under the running app", async () => {
    copyFileSync(join(migrationsDirectory, MIGRATION), join(prefix, MIGRATION));
    assert.deepEqual(await migrate(fx.stack.postgres.adminUrl, { directory: prefix }), [MIGRATION.slice(0, 14)]);
    copyFileSync(join(migrationsDirectory, HERMOSA_MIGRATION), join(prefix, HERMOSA_MIGRATION));
    assert.deepEqual(await migrate(fx.stack.postgres.adminUrl, { directory: prefix }), [HERMOSA_MIGRATION.slice(0, 14)]);
  });

  await t.test("after: Playa Hermosa - Osa Peninsula is listed once on the homepage, as a featured beach", async () => {
    const { page, app, context } = await openDiscovery(browser, DESKTOP, "en");
    try {
      await page.goto(app);
      await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
      assert.equal(await discovery(page).locator("nav button[data-beach]").count(), 5 + SURF_SPOTS.length);
      assert.equal(await discovery(page).locator(`nav button[data-beach="${HERMOSA}"]`).count(), 1);
      await listBeach(page, HERMOSA).press("Enter");
      const panel = preview(page);
      await panel.getByRole("heading", { name: "Playa Hermosa - Osa Peninsula" }).waitFor();
      assert.equal(await panel.getAttribute("data-preview-kind"), "featured");
    } finally {
      await context.close();
    }
  });

  const published: { clip?: string; photo?: string } = {};
  await t.test("after: 59 choices without duplicates, and Upload publishes at a new beach", async () => {
    for (const locale of ["en", "es-CR"] as const) {
      const { upload, gallery } = await pickers(browser, owner, locale);
      for (const list of [upload, gallery]) {
        assert.equal(list.length, 59);
        assert.equal(new Set(list.map(({ id }) => id)).size, 59);
        assert.equal(new Set(list.map(({ name }) => name)).size, 59, "each place is named once");
        assert.deepEqual(list.map(({ id }) => id).sort(), [...five, ...SURF_SPOTS.map(({ id }) => id)].sort());
      }
      assert.deepEqual(upload, gallery, "the same order in both pickers");
    }
    published.clip = await publishThroughUpload(browser, owner, "en", CLIP, NOSARA, "Synthetic Nosara clip");
    published.photo = await publishThroughUpload(browser, owner, "es-CR", PHOTO, BURICA, "Synthetic Punta Burica photo");
  });

  await t.test("after: a guest finds and plays the new beach's footage, signed out", async () => {
    assert.ok(published.clip && published.photo);
    for (const [locale, beach, id, kind] of [["en", NOSARA, published.clip, "clip"], ["es-CR", BURICA, published.photo, "photo"]] as const) {
      const tr = translations(locale);
      const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      try {
        const page = await withLocale(guest, locale);
        await page.goto(fx.origin + "/gallery");
        const form = page.getByRole("search");
        await form.getByRole("combobox", { name: tr("beach"), exact: true }).selectOption({ label: beach.name });
        await form.locator("input[type=date]").fill(DATE);
        await form.locator("button[type=submit]").tap();
        await page.waitForURL((url) => url.pathname === "/gallery" && url.searchParams.get("beach") === beach.id && url.searchParams.get("date") === DATE);
        const card = page.locator(`main a[href="/media/${id}"]`).first();
        await card.waitFor();
        assert.equal(await page.locator('main a[href^="/media/"]').evaluateAll((links) => new Set(links.map((link) => link.getAttribute("href"))).size), 1);
        await card.tap();
        await page.waitForURL((url) => url.pathname === `/media/${id}`);
        assert.equal(await page.getByRole("link", { name: tr("signIn"), exact: true }).count() > 0, true, "still signed out");
        if (kind === "clip") {
          const video = page.locator("main video");
          await video.waitFor();
          await page.waitForFunction(() => ((document.querySelector("main video") as HTMLVideoElement | null)?.readyState ?? 0) >= HTMLMediaElement.HAVE_CURRENT_DATA);
        } else {
          await page.waitForFunction(() => [...document.querySelectorAll("main img")].some((img) => (img as HTMLImageElement).naturalWidth > 0));
        }
        assert.equal((await fetch(`${fx.origin}/api/media/${id}`)).status, 200, "the public copy plays without a session");
      } finally {
        await guest.close();
      }
    }
  });

  await t.test("after: the homepage offers the new beach's weekly clip on request and its gallery", async () => {
    assert.ok(published.clip);
    assert.equal((await fx.as(fan).rpc("set_capture_shaka", { p_media_id: published.clip, p_active: true })).error, null);
    for (const [viewport, locale] of [[DESKTOP, "en"], [PHONE, "es-CR"]] as const) {
      const tr = translations(locale);
      const { page, app, clips, context } = await openDiscovery(browser, viewport, locale);
      try {
        await page.goto(app);
        await mapFrame(page).locator("button[data-cluster], button[data-beach]").first().waitFor();
        const row = listBeach(page, NOSARA.id);
        assert.equal(await row.locator("span:last-child").textContent(), tr("landingWeeklyShakaOne", { count: 1 }));
        assert.equal(await listBeach(page, BURICA.id).locator("span:last-child").textContent(), tr("landingPinEmpty"));
        await row.press("Enter");
        const panel = preview(page);
        await panel.getByRole("heading", { name: NOSARA.name }).waitFor();
        assert.equal(await panel.getAttribute("data-preview-kind"), "spot");
        assert.deepEqual(clips, []);
        assert.equal(await panel.getByRole("link", { name: tr("landingFindBeachFootage") }).getAttribute("href"), `/gallery?edit=1&beach=${NOSARA.id}`);
        const requested = page.waitForRequest((request) => request.url().endsWith(clipUrl(published.clip!)));
        await panel.getByRole("button", { name: tr("landingPlayNearbyClip"), exact: true }).click();
        await requested;
        await panel.locator("video").waitFor();
        assert.deepEqual([...new Set(clips)], [clipUrl(published.clip!)]);
      } finally {
        await context.close();
      }
    }
  });
});
