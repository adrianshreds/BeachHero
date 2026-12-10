// HERO-33 Phase 1 in a real browser, English and Costa Rican Spanish at 320, 390 and 1280 px:
// the owner of a capture the operator tool hid sees the reason and the 24-hour promise on /me and
// /media/[id] and can delete it; a moderator unhides from /mod with the keyboard (visible focus,
// 44 px targets, distinct button names, an announced notice) and from /media/[id]; double clicks,
// two tabs, the back button, and a capture that expires or starts deleting while /mod is open; a
// hostile caption stays text. HERO33_EVIDENCE_DIR, when set, receives screenshots.
// Disposable stack, synthetic accounts and media only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { translations } from "../src/lib/i18n/messages.ts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";
import { assertNoOverflow as checkOverflow, launchTestBrowser, localUrl } from "./lib/browser-harness.mts";

const WEB = new URL("..", import.meta.url).pathname;
const WIDTHS = [320, 390, 1280] as const;
const LOCALES = ["en", "es-CR"] as const;
type Locale = (typeof LOCALES)[number];

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

async function open(browser: Browser, width: number, locale: Locale, account?: Account): Promise<Page> {
  const desktop = width >= 1024;
  const options = { viewport: { width, height: desktop ? 900 : 844 }, locale: "en-US", isMobile: !desktop, hasTouch: !desktop };
  const context = account ? await fx.signedInContext(browser, account, options) : await browser.newContext(options);
  await context.addCookies([{ name: "bh-locale", value: locale, url: localUrl("APP_URL") }]);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return page;
}

/** The shared no-sideways-scroll check; on failure it also names the elements that stick out. */
async function assertNoOverflow(page: Page) {
  try {
    await checkOverflow(page);
  } catch (error) {
    const wide = await page.evaluate(() => [...document.querySelectorAll("body *")]
      .filter((element) => element.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
      .map((element) => `${element.tagName.toLowerCase()}.${String(element.className)} right=${Math.round(element.getBoundingClientRect().right)}`)
      .slice(0, 10));
    throw new Error(`${(error as Error).message}; wide elements: ${JSON.stringify(wide)}`);
  }
}

async function screenshot(page: Page, name: string) {
  const dir = process.env.HERO33_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // The label is added only for the picture and removed right after: the page keeps living (soft
  // navigations keep the body), and the overflow checks must see the page as users do.
  await page.evaluate(() => {
    const label = document.createElement("div");
    label.id = "hero33-evidence-label";
    label.textContent = "Sample data · synthetic fixture (HERO-33 local preview)";
    label.setAttribute("style", "display:block;max-width:calc(100% - 16px);box-sizing:border-box;margin:8px auto 16px;padding:4px 8px;"
      + "border-radius:8px;background:#1f323b;color:#fbfcfa;font:600 12px/1.4 Geist,system-ui,sans-serif;text-align:center");
    document.body.append(label);
  });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
  await page.evaluate(() => document.getElementById("hero33-evidence-label")?.remove());
}

/** The operator tool, as the operator runs it. */
function operatorTool(...args: string[]) {
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/moderate-media.mts", ...args, "--json"], {
    cwd: WEB, encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", BEACHHERO_OPERATOR_DB_URL: fx.stack.postgres.adminUrl,
      BEACHHERO_MEDIA_ROOT: fx.stack.mediaRoot, BEACHHERO_DEPLOYMENT: "local" },
  });
  return { status: run.status, json: JSON.parse(run.stdout) as Record<string, unknown> };
}
async function hidden(owner: Account, caption: string, reason?: string) {
  const item = await fx.published(owner, { kind: "photo", beach: "pavones", capturedOn: "2025-12-04", caption });
  const result = operatorTool("hide", "--id", item.id, ...(reason ? ["--reason", reason] : []));
  assert.equal(result.json.result, "hidden", JSON.stringify(result.json));
  return item.id;
}
async function state(id: string) {
  const { rows } = await fx.operator.query<{ status: string; unhides: number }>(
    `select m.status, (select count(*)::int from public.moderation_actions a where a.media_id = m.id and a.action = 'unhide_media') as unhides
       from public.media m where m.id = $1`, [id]);
  return rows[0];
}
async function filesLive(id: string) {
  const { rows } = await fx.operator.query<{ kind: string; id: string }>(
    `select 'original' as kind, o.id::text from public.media m join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
      where m.id = $1
     union all select 'rendition', r.object_id::text from beachhero_private.media_renditions r where r.media_id = $1`, [id]);
  assert.equal(rows.length, 2);
  return rows.map(({ kind, id: object }) =>
    existsSync(join(fx.stack.mediaRoot, kind === "original" ? "originals" : "renditions", object.slice(0, 2), object)) ? "live"
      : existsSync(join(fx.stack.mediaRoot, "quarantine", kind, object)) ? "quarantine" : "gone");
}
async function guestStatus(id: string) {
  return (await fetch(`${localUrl("APP_URL")}/api/media/${id}`, { redirect: "manual" })).status;
}
async function assertTarget(page: Page, name: string, locator: ReturnType<Page["locator"]>) {
  const box = await locator.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44, `${name}: target smaller than 44 px (${JSON.stringify(box)})`);
}

test("the owner sees why and the 24-hour promise on /me and /media/[id], at every width, and can delete", { timeout: 300_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("automod-browser-owner");
  const viewer = await fx.account("automod-browser-viewer");
  const id = await hidden(owner, "Synthetic hidden photo");

  for (const locale of LOCALES) {
    const tr = translations(locale);
    const notice = tr("hiddenWithReason", { reason: tr("hiddenReasonNotSurf") });
    for (const width of WIDTHS) {
      const label = `${width}px ${locale}`;
      const page = await open(browser, width, locale, owner);
      await page.goto(`${app}/me`, { waitUntil: "networkidle" });
      await page.getByText(notice, { exact: true }).waitFor();
      await page.getByText(tr("hiddenReviewPromise"), { exact: true }).waitFor();
      await assertNoOverflow(page);
      await screenshot(page, `owner-me-${locale}-${width}`);

      await page.goto(`${app}/media/${id}`, { waitUntil: "networkidle" });
      const panel = page.getByRole("status").filter({ hasText: notice });
      await panel.waitFor();
      await panel.getByText(tr("hiddenReviewPromise"), { exact: true }).waitFor();
      assert.equal(await page.locator("video, img[src*='/api/media/']").count(), 0, `${label}: no playback while hidden`);
      const remove = page.getByRole("button", { name: tr("deletePermanently"), exact: true });
      await remove.waitFor();
      await assertTarget(page, `${label} delete`, remove);
      assert.equal(await page.getByRole("button", { name: tr("unhide") }).count(), 0, `${label}: an owner cannot unhide`);
      await assertNoOverflow(page);
      await screenshot(page, `owner-media-${locale}-${width}`);
      await page.context().close();
    }
    // Nobody else learns the reason.
    for (const who of [undefined, viewer]) {
      const page = await open(browser, 390, locale, who);
      const response = await page.goto(`${app}/media/${id}`, { waitUntil: "networkidle" });
      assert.equal(response?.status(), 404);
      assert.ok(!(await page.content()).includes(tr("hiddenReasonNotSurf")));
      await page.context().close();
    }
  }

  // A custom reason shows verbatim, as text.
  const custom = await hidden(owner, "Synthetic custom reason", "<b>Spam</b> & a link");
  const page = await open(browser, 390, "en", owner);
  await page.goto(`${app}/media/${custom}`, { waitUntil: "networkidle" });
  await page.getByText("This capture is hidden: <b>Spam</b> & a link", { exact: true }).waitFor();
  assert.equal(await page.locator("main b").filter({ hasText: "Spam" }).count(), 0);

  // Delete permanently: both copies (here, the quarantined ones) and the row go.
  await page.goto(`${app}/media/${id}`, { waitUntil: "networkidle" });
  const before = await filesLive(id);
  assert.deepEqual(before, ["quarantine", "quarantine"]);
  await page.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await page.waitForURL(/\/me(\?|$)/);
  const { rows } = await fx.operator.query("select 1 from public.media where id = $1", [id]);
  assert.equal(rows.length, 0);
  assert.equal(await page.getByText("This capture is hidden: Not surfing related.", { exact: true }).count(), 0);
  await page.context().close();
});

test("a moderator unhides from /mod with the keyboard and from /media/[id], in both languages at every width", { timeout: 400_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("automod-browser-owner2");
  const moderator = await fx.account("automod-browser-moderator", { moderator: true });

  for (const locale of LOCALES) {
    const tr = translations(locale);
    for (const width of WIDTHS) {
      const label = `${width}px ${locale}`;
      const caption = `Synthetic ${locale} ${width} capture`;
      const other = await hidden(owner, `Synthetic other ${locale} ${width}`);
      const id = await hidden(owner, caption);
      const page = await open(browser, width, locale, moderator);
      await page.goto(`${app}/mod`, { waitUntil: "networkidle" });
      const section = page.getByRole("region", { name: tr("recentHidden"), exact: true });
      await section.waitFor();
      const item = section.getByRole("listitem").filter({ hasText: caption });
      await item.getByText(tr("hiddenReasonNotSurf")).waitFor();
      await item.getByText(new RegExp(tr("hiddenOn", { date: "" }).trim())).waitFor();
      const button = item.getByRole("button");
      // Distinct names: each Unhide button names its own capture.
      const name = await button.getAttribute("aria-label");
      assert.ok(name?.startsWith(`${tr("unhide")} ${caption},`), `${label}: ${name}`);
      const otherName = await section.getByRole("listitem").filter({ hasText: `Synthetic other ${locale} ${width}` }).getByRole("button").getAttribute("aria-label");
      assert.notEqual(name, otherName);
      await assertTarget(page, `${label} unhide`, button);
      await assertNoOverflow(page);
      await screenshot(page, `mod-recently-hidden-${locale}-${width}`);

      // Keyboard only: from the capture link, Tab reaches Unhide, which shows a visible focus ring; Enter unhides.
      await item.getByRole("link", { name: caption }).focus();
      await page.keyboard.press("Tab");
      const focus = await button.evaluate((element) => ({
        active: document.activeElement === element,
        visible: element.matches(":focus-visible"),
        outline: getComputedStyle(element).outlineStyle,
        width: Number.parseFloat(getComputedStyle(element).outlineWidth),
      }));
      assert.deepEqual([focus.active, focus.visible], [true, true], label);
      assert.ok(focus.outline !== "none" && focus.width >= 2, `${label}: focus ring ${JSON.stringify(focus)}`);
      if (width === 390) await screenshot(page, `mod-unhide-focus-${locale}-${width}`);
      await page.keyboard.press("Enter");
      await page.waitForURL(/mod=unhidden/);
      // The result is announced (a status region) and stated in text.
      await page.getByRole("status").filter({ hasText: tr("modUnhidden") }).waitFor();
      assert.equal(await section.getByRole("listitem").filter({ hasText: caption }).count(), 0, `${label}: left the hidden list`);
      await assertNoOverflow(page);
      await screenshot(page, `mod-unhidden-${locale}-${width}`);
      assert.deepEqual(await state(id), { status: "published", unhides: 1 });
      assert.deepEqual(await filesLive(id), ["live", "live"]);
      assert.equal(await guestStatus(id), 200);

      // From the capture's own page.
      await page.goto(`${app}/media/${other}`, { waitUntil: "networkidle" });
      const onPage = page.getByRole("button", { name: `${tr("unhide")} Synthetic other ${locale} ${width}`, exact: true });
      await assertTarget(page, `${label} media unhide`, onPage);
      await assertNoOverflow(page);
      if (width !== 1280) await screenshot(page, `mod-media-hidden-${locale}-${width}`);
      await onPage.click();
      await page.waitForURL(new RegExp(`/media/${other}\\?mod=unhidden`));
      await page.getByRole("status").filter({ hasText: tr("modUnhidden") }).waitFor();
      await page.locator("main img[src*='/api/media/']").first().waitFor();
      await assertNoOverflow(page);
      assert.equal(await guestStatus(other), 200);
      await page.context().close();
    }
  }
});

test("double click, two tabs, the back button, and expiry or deletion while /mod is open", { timeout: 240_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("automod-browser-owner3");
  const moderator = await fx.account("automod-browser-moderator2", { moderator: true });
  const tr = translations("en");
  const unhideButton = (page: Page, caption: string) =>
    page.getByRole("region", { name: "Recently hidden", exact: true }).getByRole("listitem").filter({ hasText: caption }).getByRole("button");

  // Double click: one unhide, one audit row, and a calm notice.
  const doubled = await hidden(owner, "Synthetic double click");
  const page = await open(browser, 390, "en", moderator);
  await page.goto(`${app}/mod`, { waitUntil: "networkidle" });
  await unhideButton(page, "Synthetic double click").dblclick();
  await page.waitForURL(/mod=(unhidden|already_visible)/);
  await page.getByRole("status").filter({ hasText: /The capture is visible again\.|It was already visible\./ }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(await state(doubled), { status: "published", unhides: 1 });
  assert.deepEqual(await filesLive(doubled), ["live", "live"]);
  assert.equal(await page.locator("main [role=alert]").count(), 0);

  // Back after the redirect: no second unhide, no error, the item is not offered again.
  await page.goBack({ waitUntil: "networkidle" });
  assert.equal(await unhideButton(page, "Synthetic double click").count(), 0);
  assert.equal(await page.locator("main [role=alert]").count(), 0);
  assert.deepEqual(await state(doubled), { status: "published", unhides: 1 });

  // Two tabs on the same item: the second learns it was already visible.
  const twice = await hidden(owner, "Synthetic two tabs");
  const second = await page.context().newPage();
  for (const tab of [page, second]) await tab.goto(`${app}/mod`, { waitUntil: "networkidle" });
  await unhideButton(page, "Synthetic two tabs").click();
  await page.getByRole("status").filter({ hasText: tr("modUnhidden") }).waitFor();
  await unhideButton(second, "Synthetic two tabs").click();
  await second.getByRole("status").filter({ hasText: tr("modAlreadyVisible") }).waitFor();
  assert.deepEqual(await state(twice), { status: "published", unhides: 1 });
  await second.close();

  // The capture expires while /mod is open: refused, still hidden, and the page then says why.
  const expiring = await hidden(owner, "Synthetic expiring meanwhile");
  await page.goto(`${app}/mod`, { waitUntil: "networkidle" });
  await fx.operator.query("update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = $1", [expiring]);
  await unhideButton(page, "Synthetic expiring meanwhile").click();
  await page.waitForURL(/mod=unhide_expired/);
  await page.getByRole("status").filter({ hasText: tr("modUnhideExpired") }).waitFor();
  const expiredItem = page.getByRole("region", { name: "Recently hidden", exact: true }).getByRole("listitem").filter({ hasText: "Synthetic expiring meanwhile" });
  await expiredItem.getByText(tr("modUnhideExpired")).waitFor();
  assert.equal(await expiredItem.getByRole("button").count(), 0);
  assert.deepEqual(await state(expiring), { status: "hidden", unhides: 0 });
  assert.equal(await guestStatus(expiring), 404);
  await screenshot(page, "mod-expired-meanwhile-en-390");

  // The owner starts deleting it while /mod is open: refused, and the page then says why.
  const deleting = await hidden(owner, "Synthetic deleting meanwhile");
  await page.goto(`${app}/mod`, { waitUntil: "networkidle" });
  assert.equal((await fx.as(owner).rpc("begin_media_deletion", { p_media_id: deleting })).error, null);
  await unhideButton(page, "Synthetic deleting meanwhile").click();
  await page.waitForURL(/mod=unhide_deleting/);
  await page.getByRole("status").filter({ hasText: tr("modUnhideDeleting") }).waitFor();
  assert.deepEqual(await state(deleting), { status: "hidden", unhides: 0 });
  assert.equal(await guestStatus(deleting), 404);
  await assertNoOverflow(page);
  await page.context().close();
});

test("a hostile caption stays text on /mod; non-moderators see no hidden captures", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("automod-browser-owner4");
  const viewer = await fx.account("automod-browser-viewer2");
  const moderator = await fx.account("automod-browser-moderator3", { moderator: true });
  const hostile = `<img src=x onerror="window.__pwned=1">Synthetic hostile`;
  const id = await hidden(owner, hostile);

  const page = await open(browser, 390, "en", moderator);
  await page.goto(`${app}/mod`, { waitUntil: "networkidle" });
  const item = page.getByRole("region", { name: "Recently hidden", exact: true }).getByRole("listitem").filter({ hasText: "Synthetic hostile" });
  await item.getByRole("link", { name: hostile, exact: true }).waitFor();
  assert.equal(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned), undefined);
  assert.equal(await page.locator("main img[src='x']").count(), 0);
  assert.ok((await item.getByRole("button").getAttribute("aria-label"))?.startsWith(`Unhide ${hostile},`));
  await page.context().close();

  for (const who of [undefined, viewer, owner]) {
    const visitor = await open(browser, 390, "en", who);
    await visitor.goto(`${app}/mod`, { waitUntil: "networkidle" });
    assert.equal(await visitor.getByRole("region", { name: "Recently hidden", exact: true }).count(), 0);
    assert.ok(!(await visitor.content()).includes(id));
    await visitor.context().close();
  }
});
