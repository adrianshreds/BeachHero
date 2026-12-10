// HERO-16 public profile in a browser: Lifetime Shakas with the owner's Edit profile button directly under it,
// Pinned clips (owner pin and unpin, stale pins gone on read), and the compact 30-day capture activity, photos and clips
// (HERO-34; both window edges, the default day, dots by keyboard and touch, links only to captures that can be opened, a busy
// day paged so every playable clip is reachable, and the empty states: no buttons and no selection ring when nothing was posted). Guests, another signed-in account and the owner; English and Costa Rican Spanish; no sideways
// scrolling at 320, 390, 768 and 1280 px, standard and doubled root text, with a 3:1 boundary on every calendar dot; keyboard focus on the
// selected day (Tab and Shift+Tab in and out) distinct from its selected ring in forced and normal colours. Set PROFILE_EVIDENCE_DIR to also save labelled screenshots.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { translations } from "../src/lib/i18n/messages.ts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";
import { assertNoOverflow, launchTestBrowser, localUrl } from "./lib/browser-harness.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

type Locale = "en" | "es-CR";
const WIDTHS = [320, 390, 768, 1280];

async function open(browser: Browser, app: string, width: number, locale: Locale, account?: Account): Promise<Page> {
  const touch = width < 900;
  const options = { viewport: { width, height: 900 }, locale: "en-US", isMobile: touch, hasTouch: touch };
  const context = account ? await fx.signedInContext(browser, account, options) : await browser.newContext(options);
  await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  return page;
}

function costaRicaDay(offset: number) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const longDay = (day: string, locale: Locale) => new Date(`${day}T00:00:00Z`).toLocaleDateString(
  locale === "es-CR" ? "es-CR" : "en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

async function screenshot(page: Page, name: string) {
  const dir = process.env.PROFILE_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.evaluate(() => {
    const label = document.createElement("div");
    label.textContent = "Sample data · synthetic fixture (HERO-16 local preview)";
    label.setAttribute("style", "display:block;width:max-content;margin:8px auto 16px;padding:4px 8px;border-radius:8px;"
      + "background:#1f323b;color:#fbfcfa;font:600 12px/1.4 Geist,system-ui,sans-serif");
    document.body.append(label);
  });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

// Every date's dot has a boundary of at least 3:1 against the panel behind it (WCAG 2.2 non-text contrast), the five
// levels have five different fills, and the selected ring and the focus outline differ from that boundary and from each other.
// An empty window (empty: true) has plain, non-interactive day cells and no selected day, so only the boundaries and fills count.
async function assertDotBoundaries(page: Page, label: string, { empty = false } = {}) {
  const report = await page.locator(".clip-activity").evaluate((section) => {
    const rgb = (value: string) => (value.match(/rgba?\(([^)]+)\)/)?.[1] ?? "").split(/[ ,/]+/).filter(Boolean).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const c = [r, g, b].map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => p - q); return (y + 0.05) / (x + 0.05); };
    const panel = rgb(getComputedStyle(section).backgroundColor);
    const ring = (shadow: string) => ({ color: rgb(shadow), width: Number(shadow.match(/(\d+(?:\.\d+)?)px\s+inset/)?.[1] ?? 0) });
    const days = [...section.querySelectorAll<HTMLElement>(".clip-activity-day")];
    const dots = days.map((day) => {
      const style = getComputedStyle(day.querySelector(".clip-activity-dot")!);
      const edge = ring(style.boxShadow);
      return { day: day.dataset.day, tag: day.tagName.toLowerCase(), enabled: !(day as HTMLButtonElement).disabled,
        width: edge.width, ratio: ratio(edge.color, panel), edge: edge.color.join(",") };
    });
    const fills = new Set([...section.querySelectorAll(".clip-activity-legend .clip-activity-dot")].map((dot) => getComputedStyle(dot).backgroundColor));
    const selected = days.find((day) => day.getAttribute("aria-pressed") === "true");
    const selectedRing = selected ? ring(getComputedStyle(selected).boxShadow).color.join(",") : null;
    const hex = getComputedStyle(section).getPropertyValue("--coastal-focus").trim().replace("#", "");   // the :focus-visible outline colour
    const focus = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",");
    return { panel: panel.join(","), dots, fills: fills.size, selectedRing, focus };
  });
  assert.equal(report.panel, "251,252,250", `${label}: the calendar panel is the Coastal paper #FBFCFA`);
  assert.equal(report.dots.length, 30, `${label}: 30 dots`);
  for (const dot of report.dots) {
    assert.equal(dot.tag, empty ? "span" : "button", `${label}: ${dot.day} is ${empty ? "a plain cell" : "a button"}`);
    assert.ok(dot.enabled, `${label}: ${dot.day} is an enabled date`);
    assert.ok(dot.width >= 1 && dot.ratio >= 3, `${label}: ${dot.day} dot boundary ${dot.ratio.toFixed(2)}:1, ${dot.width}px (needs 3:1)`);
  }
  assert.equal(report.fills, 5, `${label}: five levels, five fills`);
  const edge = report.dots[0].edge;
  if (empty) {
    assert.equal(report.selectedRing, null, `${label}: no selected day in an empty window`);
    assert.notEqual(report.focus, edge, `${label}: focus ${report.focus} and dot boundary ${edge} are distinct`);
    return;
  }
  assert.ok(report.selectedRing !== edge && report.focus !== edge && report.selectedRing !== report.focus,
    `${label}: selected ring ${report.selectedRing}, focus ${report.focus} and dot boundary ${edge} are distinct`);
}

// Keyboard focus on the calendar, with Tab and Shift+Tab: Tab lands on the selected day (the roving tab stop), the next Tab
// leaves the calendar, Shift+Tab comes back to the same day and the next one leaves it backwards. The focused selected day
// shows a focus indicator distinct from its selected ring, uncut by any ancestor. In forced colours: the selected ring is a 2px
// Highlight border and focus a 3px CanvasText outline 2px outside it. In normal colours the Coastal styling is as designed:
// 2px inset ink ring and a 3px Coastal focus outline on the edge.
async function assertCalendarFocus(page: Page, label: string, forced: boolean) {
  assert.equal(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), forced, `${label}: forced colours ${forced}`);
  const day = page.locator('button.clip-activity-day[aria-pressed="true"]');
  // mark the tab stops just before and after the calendar's own (only one day is in the tab order)
  await day.evaluate((target) => {
    const tabbable = [...document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, video[controls], [tabindex]")]
      .filter((node) => node.tabIndex >= 0 && !(node as HTMLButtonElement).disabled && node.getClientRects().length > 0);
    const index = tabbable.indexOf(target as HTMLElement);
    tabbable[index - 1].dataset.tabBefore = "1";
    tabbable[index + 1].dataset.tabAfter = "1";
  });
  const styles = () => day.evaluate((node) => {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    const reach = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    const clipped: string[] = [];
    for (let up = node.parentElement; up && up !== document.body; up = up.parentElement) {
      const box = getComputedStyle(up);
      if (box.overflowX === "visible" && box.overflowY === "visible") continue;
      const r = up.getBoundingClientRect();
      if (rect.left - reach < r.left || rect.right + reach > r.right || rect.top - reach < r.top || rect.bottom + reach > r.bottom) clipped.push(up.className);
    }
    return {
      focused: node === document.activeElement, focusVisible: node.matches(":focus-visible"),
      outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor} offset ${style.outlineOffset}`,
      outlineStyle: style.outlineStyle, outlineColor: style.outlineColor,
      border: `${style.borderTopStyle} ${style.borderTopWidth} ${style.borderTopColor}`, borderColor: style.borderTopColor,
      shadow: style.boxShadow, clipped,
      canvasText: (() => { const probe = document.createElement("i"); probe.style.color = "CanvasText"; document.body.append(probe);
        const color = getComputedStyle(probe).color; probe.remove(); return color; })(),
      highlight: (() => { const probe = document.createElement("i"); probe.style.color = "Highlight"; document.body.append(probe);
        const color = getComputedStyle(probe).color; probe.remove(); return color; })(),
    };
  });
  const active = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset ?? {});
  const focusedStyle = (seen: Awaited<ReturnType<typeof styles>>, how: string) => {
    assert.ok(seen.focused && seen.focusVisible, `${label}: ${how} lands on the selected day with visible focus`);
    assert.deepEqual(seen.clipped, [], `${label}: ${how}: no ancestor cuts the focus outline`);
    if (forced) {
      assert.equal(seen.outline, `solid 3px ${seen.canvasText} offset 2px`, `${label}: ${how}: 3px CanvasText focus outline 2px outside`);
      assert.equal(seen.border, `solid 2px ${seen.highlight}`, `${label}: ${how}: the selected ring stays a 2px Highlight border`);
      assert.notEqual(seen.outlineColor, seen.borderColor, `${label}: ${how}: focus and selection differ in colour`);
    } else {
      assert.equal(seen.outline, "solid 3px rgb(23, 104, 119) offset 0px", `${label}: ${how}: Coastal focus outline`);
      assert.equal(seen.shadow, "rgb(31, 50, 59) 0px 0px 0px 2px inset", `${label}: ${how}: Coastal 2px ink selected ring`);
    }
  };
  await page.locator("[data-tab-before]").focus();
  await page.keyboard.press("Tab");
  focusedStyle(await styles(), "Tab");
  await page.keyboard.press("Tab");
  assert.equal((await active()).tabAfter, "1", `${label}: the next Tab leaves the calendar (one tab stop)`);
  await page.keyboard.press("Shift+Tab");
  focusedStyle(await styles(), "Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  assert.equal((await active()).tabBefore, "1", `${label}: the next Shift+Tab leaves the calendar backwards`);
  const rest = await styles();
  assert.ok(!rest.focused, `${label}: the day is no longer focused`);
  if (forced) {
    assert.equal(rest.outlineStyle, "none", `${label}: no focus outline once focus left`);
    assert.equal(rest.border, `solid 2px ${rest.highlight}`, `${label}: still marked selected after focus left`);
  } else {
    assert.equal(rest.outlineStyle, "none", `${label}: no focus outline once focus left`);
    assert.equal(rest.shadow, "rgb(31, 50, 59) 0px 0px 0px 2px inset", `${label}: still marked selected after focus left`);
  }
  await page.evaluate(() => document.querySelectorAll<HTMLElement>("[data-tab-before], [data-tab-after]").forEach((node) => {
    delete node.dataset.tabBefore; delete node.dataset.tabAfter;
  }));
}

test("HERO-16 / HERO-34: Lifetime Shakas, Edit profile, Pinned clips and 30-day capture activity", { timeout: 300_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("hero16-owner");
  const other = await fx.account("hero16-other");
  const moderator = await fx.account("hero16-moderator", { moderator: true });
  const quiet = await fx.account("hero16-quiet");
  const username = `tide${Date.now().toString(36)}`;
  const quietName = `calm${Date.now().toString(36)}`;
  assert.equal((await fx.as(owner).rpc("save_public_profile", { p_username: username, p_bio: "Sample data: synthetic surfer" })).data, "saved");
  assert.equal((await fx.as(quiet).rpc("save_public_profile", { p_username: quietName, p_bio: "" })).data, "saved");

  const make = async (caption: string, kind: "clip" | "photo", daysAgo: number, shift = "0 seconds") => {
    const item = await fx.published(owner, { kind, beach: "uvita", capturedOn: "2026-11-20", caption });
    await fx.operator.query(`update public.media set published_at =
      (((now() at time zone 'America/Costa_Rica')::date - $2::int)::timestamp at time zone 'America/Costa_Rica') + $3::interval
      where id = $1`, [item.id, daysAgo, shift]);
    return item;
  };
  const today = await make("Sample today clip", "clip", 0, "1 hour");
  const first = await make("Sample first-day clip", "clip", 29);
  const dayBefore = await make("Sample day-before clip", "clip", 29, "-1 second");
  const twoA = await make("Sample two-day clip A", "clip", 2, "2 hours");
  await make("Sample two-day clip B", "clip", 2, "3 hours");
  const photo = await make("Sample today photo", "photo", 0, "2 hours");
  for (const item of [today, first, dayBefore, photo]) {
    assert.ok((await fx.as(other).rpc("set_capture_shaka", { p_media_id: item.id, p_active: true })).data);
  }
  for (const item of [today, twoA]) {
    assert.equal((await fx.as(owner).rpc("set_clip_pin", { p_media_id: item.id, p_pinned: true })).data, "pinned");
  }
  assert.equal((await fx.as(other).rpc("set_clip_pin", { p_media_id: first.id, p_pinned: true })).data, "unavailable");
  assert.equal((await fx.as(owner).rpc("set_clip_pin", { p_media_id: photo.id, p_pinned: true })).data, "unavailable");
  const profile = `${app}/u/${username}`;

  // ---- guests, in both languages, at every width
  for (const locale of ["en", "es-CR"] as const) {
    const tr = translations(locale);
    for (const width of WIDTHS) {
      const label = `guest ${width}px ${locale}`;
      const page = await open(browser, app, width, locale);
      await page.goto(profile, { waitUntil: "networkidle" });
      await page.getByRole("heading", { level: 1, name: `@${username}` }).waitFor();
      assert.equal((await page.locator(".profile-lifetime").innerText()).replace(/\s+/g, " "), `4 ${tr("profileLifetimeShakaOther")}`, label);
      assert.equal(await page.getByRole("link", { name: tr("profileEdit") }).count(), 0, `${label}: no Edit profile`);
      assert.equal(await page.getByRole("button", { name: tr("pin") }).count(), 0, `${label}: no pin control`);

      const pins = page.locator(".profile-pin");
      assert.equal(await pins.count(), 2, label);
      assert.deepEqual(await page.locator(".profile-pin video").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("src"))),
        [`/api/media/${twoA.id}`, `/api/media/${today.id}`], `${label}: newest pin first, played from the public copy`);

      const activity = page.getByRole("region", { name: tr("profileActivity") });
      await activity.getByText(tr("profileActivityTotalOther", { count: 5 })).waitFor();
      const dots = page.getByRole("group", { name: tr("profileActivityCalendar") }).getByRole("button");
      assert.equal(await dots.count(), 30, `${label}: 30 days`);
      assert.equal(await page.locator(`[data-day="${costaRicaDay(-29)}"]`).count(), 1, `${label}: the window's first day`);
      assert.equal(await page.locator(`[data-day="${costaRicaDay(-30)}"]`).count(), 0, `${label}: not the day before`);
      assert.equal(await page.locator(`[data-day="${costaRicaDay(0)}"]`).getAttribute("aria-pressed"), "true", `${label}: today selected`);
      assert.equal(await page.locator(`[data-day="${costaRicaDay(0)}"]`).getAttribute("aria-label"),
        tr("profileActivityDayLabel", { date: longDay(costaRicaDay(0), locale), clips: tr("profileActivityClipOther", { count: 2 }) }), label);
      const selected = page.locator(".clip-activity-selected");
      assert.deepEqual(await selected.getByRole("link").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href"))),
        [`/media/${photo.id}`, `/media/${today.id}`], `${label}: the photo and the clip, newest first`);
      await selected.getByRole("heading", { name: tr("profileActivityThatDay") }).waitFor();
      assert.equal((await selected.locator(".clip-activity-date").innerText()).replace(/\s+/g, " "),
        `${longDay(costaRicaDay(0), locale)} · ${tr("profileActivityClipOther", { count: 2 })}`, `${label}: the date as plain text`);
      assert.equal(await page.locator(".clip-activity select, .clip-activity [role=combobox]").count(), 0, `${label}: no date dropdown`);
      await assertNoOverflow(page);
      await assertDotBoundaries(page, label);
      if (locale === "en" && [390, 768, 1280].includes(width)) await screenshot(page, `after-guest-${width}`);
      // doubled root text: the dots keep their boundary and nothing scrolls sideways
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      await assertNoOverflow(page);
      await assertDotBoundaries(page, `${label} 200% text`);
      await page.context().close();
    }
  }

  // ---- dates are chosen through the dots only: keyboard and touch (390 px phone)
  {
    const tr = translations("en");
    const page = await open(browser, app, 390, "en");
    await page.goto(profile, { waitUntil: "networkidle" });
    const selected = page.locator(".clip-activity-selected");
    const day = (offset: number) => page.locator(`[data-day="${costaRicaDay(offset)}"]`);
    await day(0).focus();
    await page.keyboard.press("ArrowUp");
    assert.equal(await day(-1).getAttribute("aria-pressed"), "true");
    assert.ok(await day(-1).evaluate((node) => node === document.activeElement), "focus follows the selection");
    await selected.getByText(tr("profileActivityDayEmpty")).waitFor();
    assert.equal((await selected.locator(".clip-activity-date").innerText()).replace(/\s+/g, " "),
      `${longDay(costaRicaDay(-1), "en")} · ${tr("profileActivityClipOther", { count: 0 })}`);
    await page.keyboard.press("Home");
    await selected.getByRole("link", { name: /Sample first-day clip/ }).waitFor();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await day(-29).getAttribute("aria-pressed"), "true", "no move before the window");
    await page.keyboard.press("End");
    assert.equal(await day(0).getAttribute("aria-pressed"), "true");
    await day(-2).tap();
    assert.equal(await day(-2).getAttribute("aria-pressed"), "true", "a tap selects the day");
    await selected.locator(".clip-activity-date").filter({ hasText: tr("profileActivityClipOther", { count: 2 }) }).waitFor();
    assert.deepEqual(await selected.getByRole("link").allInnerTexts().then((texts) => texts.map((text) => text.split("\n")[0]).sort()),
      ["Sample two-day clip A", "Sample two-day clip B"]);
    await day(-29).click();
    await selected.getByRole("link", { name: /Sample first-day clip/ }).waitFor();
    await page.context().close();
  }

  // ---- keyboard focus on the selected day, forced and normal colours, both languages, the audited 320x568 and 1280x900
  for (const forced of [true, false]) {
    for (const locale of ["en", "es-CR"] as const) {
      for (const [width, height] of [[320, 568], [1280, 900]] as const) {
        for (const text of ["100%", "200%"]) {
          const label = `focus ${forced ? "forced colours" : "Coastal"} ${width}x${height} ${locale} ${text} text`;
          const touch = width < 900;
          const context = await browser.newContext({ viewport: { width, height }, locale: "en-US", isMobile: touch, hasTouch: touch,
            forcedColors: forced ? "active" : "none" });
          await context.addCookies([{ name: "bh-locale", value: locale, url: app }]);
          const page = await context.newPage();
          page.setDefaultTimeout(8_000);
          await page.goto(profile, { waitUntil: "networkidle" });
          if (text === "200%") await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
          await assertCalendarFocus(page, label, forced);
          await assertNoOverflow(page);
          if (locale === "en" && text === "100%") {
            await page.locator('button.clip-activity-day[aria-pressed="true"]').focus();
            await screenshot(page, `focus-${forced ? "forced" : "coastal"}-${width}`);
          }
          await context.close();
        }
      }
    }
  }

  // ---- the owner: Edit profile directly under Lifetime Shakas, pin and unpin
  for (const width of [390, 1280]) {
    const tr = translations("en");
    const page = await open(browser, app, width, "en", owner);
    await page.goto(profile, { waitUntil: "networkidle" });
    const lifetime = await page.locator(".profile-lifetime").boundingBox();
    const edit = page.getByRole("link", { name: tr("profileEdit") });
    assert.equal(await edit.getAttribute("href"), "/settings");
    assert.ok(await page.locator(".profile-lifetime + a.profile-edit").count(), "Edit profile follows Lifetime Shakas");
    const box = (await edit.boundingBox())!;
    assert.ok(lifetime && box.y >= lifetime.y + lifetime.height - 1 && box.y - (lifetime.y + lifetime.height) < 40, `${width}px: directly under`);
    assert.ok(box.x < lifetime.x + lifetime.width && box.x + box.width > lifetime.x, `${width}px: in the same column`);
    if (width === 390) await screenshot(page, "after-owner-390");
    if (width === 1280) await screenshot(page, "after-owner-1280");
    await page.context().close();
  }
  {
    const tr = translations("en");
    const page = await open(browser, app, 390, "en", owner);
    await page.goto(profile, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: tr("pinLabel", { title: "Sample first-day clip" }) }).click();
    await page.locator(".profile-pin").nth(2).waitFor();
    assert.equal(await page.locator(".profile-pin").count(), 3);
    await page.getByRole("button", { name: tr("pinLabel", { title: "Sample two-day clip B" }) }).click();
    await page.getByRole("alert").filter({ hasText: tr("pinLimit") }).waitFor();
    await page.locator(".profile-pins").getByRole("button", { name: tr("unpinLabel", { title: "Sample today clip" }) }).click();
    await page.waitForFunction(() => document.querySelectorAll(".profile-pin").length === 2);
    assert.equal(await page.getByRole("button", { name: tr("pinLabel", { title: "Sample today photo" }) }).count(), 0, "photos have no pin");
    await page.context().close();
  }

  // ---- another signed-in account: plays pins, no owner controls
  {
    const tr = translations("en");
    const page = await open(browser, app, 390, "en", other);
    await page.goto(profile, { waitUntil: "networkidle" });
    assert.equal(await page.getByRole("link", { name: tr("profileEdit") }).count(), 0);
    assert.equal(await page.locator(".pin-control").count(), 0);
    assert.equal(await page.locator(".profile-pin video").count(), 2);
    await page.context().close();
  }

  // ---- stale pins: hidden and expired clips drop out on the next read
  assert.equal((await fx.as(moderator).rpc("hide_media", { p_media_id: twoA.id, p_reason: "Synthetic moderation" })).error, null);
  await fx.operator.query("update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 minute' where id = $1", [first.id]);
  {
    const tr = translations("en");
    const page = await open(browser, app, 390, "en");
    await page.goto(profile, { waitUntil: "networkidle" });
    await page.locator(".profile-pins").getByText(tr("profilePinsEmpty")).waitFor();
    // Lifetime keeps the Shaka on the expired-but-not-yet-removed clip; the window drops both clips and keeps the photo.
    assert.equal((await page.locator(".profile-lifetime").innerText()).replace(/\s+/g, " "), `4 ${tr("profileLifetimeShakaOther")}`);
    await page.getByText(tr("profileActivityTotalOther", { count: 3 })).waitFor();
    await page.context().close();
  }

  // ---- empty profile
  for (const width of [390, 1280]) {
    const tr = translations("en");
    const page = await open(browser, app, width, "en");
    await page.goto(`${app}/u/${quietName}`, { waitUntil: "networkidle" });
    await page.getByText(tr("profileActivityNone")).waitFor();
    await page.getByText(tr("profilePinsEmpty")).waitFor();
    assert.equal((await page.locator(".profile-lifetime").innerText()).replace(/\s+/g, " "), `0 ${tr("profileLifetimeShakaOther")}`);
    assert.equal(await page.locator(".clip-activity-selected").count(), 0, "no day details when the window is empty");
    // no dead selection ring: 30 plain day cells, none pressed, no buttons, and a click selects nothing
    assert.equal(await page.locator('.clip-activity [aria-pressed="true"]').count(), 0, `empty ${width}px: nothing pressed`);
    assert.equal(await page.locator("button.clip-activity-day").count(), 0, `empty ${width}px: no day buttons`);
    assert.equal(await page.locator(".clip-activity-day").count(), 30, `empty ${width}px: 30 day cells`);
    await assertDotBoundaries(page, `empty ${width}px`, { empty: true });
    await page.locator(`[data-day="${costaRicaDay(0)}"]`).click();
    await page.locator(`[data-day="${costaRicaDay(-5)}"]`).click();
    assert.equal(await page.locator('.clip-activity [aria-pressed="true"]').count(), 0, `empty ${width}px: a click presses nothing`);
    assert.equal(await page.locator(".clip-activity-selected").count(), 0, `empty ${width}px: a click opens no day details`);
    await assertNoOverflow(page);
    await screenshot(page, `after-empty-${width}`);
    await page.context().close();
  }

  // ---- a busy day: 21 playable clips and one damaged clip; every playable one is reachable, 20 per page
  const busy = await fx.account("hero16-busy");
  const busyName = `busy${Date.now().toString(36)}`;
  assert.equal((await fx.as(busy).rpc("save_public_profile", { p_username: busyName, p_bio: "" })).data, "saved");
  // One real publication, then 21 synthetic siblings on the same Costa Rica day (the publication limit allows
  // 12 attempts an hour, so they are written as the database owner): 20 with a ready public copy, and the
  // newest one with its public copy's file gone (counted, not playable). Links are all a guest needs here.
  const seed = await fx.published(busy, { kind: "clip", beach: "uvita", capturedOn: "2026-11-20", caption: "Sample busy clip 1" });
  const { rows: siblings } = await fx.operator.query<{ id: string }>(
    `insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
     select n.id, m.owner_id, m.beach_id, m.captured_on, 'clip', 'video/mp4', m.owner_id || '/' || n.id || '.mp4', 'published',
            now(), 'Sample busy clip ' || n.i
       from public.media m cross join (select gen_random_uuid() as id, i from generate_series(2, 22) i) n
      where m.id = $1
     returning id`, [seed.id]);
  assert.equal(siblings.length, 21);
  await fx.operator.query(`insert into storage.objects (bucket_id, name, owner, version, metadata)
    select 'media', name, m.owner_id, 'v-' || m.id, jsonb_build_object('size', 100, 'mimetype', 'video/mp4', 'eTag', 'r-' || m.id)
      from public.media m cross join lateral (values (m.storage_path), (m.owner_id || '/rendition-' || m.id || '.mp4')) f(name)
     where m.id = any($1::uuid[])`, [siblings.map((row) => row.id)]);
  await fx.operator.query(`insert into beachhero_private.media_renditions (media_id, storage_path, content_type, object_id, revision, byte_size)
    select m.id, o.name, 'video/mp4', o.id, 'v-' || m.id, 100
      from public.media m join storage.objects o on o.bucket_id = 'media' and o.name = m.owner_id || '/rendition-' || m.id || '.mp4'
     where m.id = any($1::uuid[])`, [siblings.map((row) => row.id)]);
  const { rows: ordered } = await fx.operator.query<{ id: string; n: number }>(
    `update public.media set published_at =
       (((now() at time zone 'America/Costa_Rica')::date - 3)::timestamp at time zone 'America/Costa_Rica')
       + split_part(caption, ' ', 4)::int * interval '1 minute'
     where owner_id = $1 returning id, split_part(caption, ' ', 4)::int as n`, [busy.id]);
  const byNumber = new Map(ordered.map((row) => [row.n, row.id]));
  const damaged = byNumber.get(22)!;
  await fx.operator.query(`delete from storage.objects o using beachhero_private.media_renditions r
    where r.media_id = $1 and o.id = r.object_id`, [damaged]);
  const busyIds = Array.from({ length: 21 }, (_, index) => byNumber.get(index + 1)!);
  for (const [locale, width] of [["en", 390], ["es-CR", 1280]] as const) {
    const tr = translations(locale);
    const label = `busy day ${width}px ${locale}`;
    const page = await open(browser, app, width, locale);
    await page.goto(`${app}/u/${busyName}`, { waitUntil: "networkidle" });
    const selected = page.locator(".clip-activity-selected");
    const clipLinks = () => selected.locator(".clip-activity-clips a")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")!.replace("/media/", "")));
    assert.equal(await page.locator(`[data-day="${costaRicaDay(-3)}"]`).getAttribute("aria-pressed"), "true", label);
    await selected.locator(".clip-activity-date").filter({ hasText: tr("profileActivityClipOther", { count: 22 }) }).waitFor();
    const firstPage = await clipLinks();
    assert.equal(firstPage.length, 20, `${label}: 20 per page`);
    assert.equal(firstPage[0], busyIds[20], `${label}: newest playable first`);
    await selected.getByText(tr("profileActivityUnavailableOne", { count: 1 })).waitFor();
    assert.equal(await selected.getByRole("link", { name: tr("profileActivityNewestClips") }).count(), 0, label);
    if (width === 390) await screenshot(page, "busy-day-page1-390");
    await selected.getByRole("link", { name: tr("profileActivityMoreClips") }).click();
    await page.waitForURL((url) => url.searchParams.get("day") === costaRicaDay(-3) && url.searchParams.has("clips"));
    await selected.getByRole("link", { name: tr("profileActivityNewestClips") }).waitFor();
    assert.equal(await page.locator(`[data-day="${costaRicaDay(-3)}"]`).getAttribute("aria-pressed"), "true", `${label}: day kept`);
    const secondPage = await clipLinks();
    assert.deepEqual(secondPage, [busyIds[0]], `${label}: the rest of the day`);
    assert.deepEqual([...firstPage, ...secondPage].sort(), [...busyIds].sort(), `${label}: every playable clip exactly once`);
    assert.equal(await selected.getByRole("link", { name: tr("profileActivityMoreClips") }).count(), 0, `${label}: last page`);
    await selected.getByText(tr("profileActivityUnavailableOne", { count: 1 })).waitFor();
    await assertNoOverflow(page);
    if (width === 390) await screenshot(page, "busy-day-page2-390");
    await selected.getByRole("link", { name: tr("profileActivityNewestClips") }).click();
    await page.waitForURL((url) => !url.searchParams.has("clips"));
    await page.waitForFunction(() => document.querySelectorAll(".clip-activity-clips a").length === 20);
    await page.context().close();
  }
});
