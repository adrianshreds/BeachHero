// HERO-5 map and check-ins, and HERO-35's Beach activity of all 59 placed beaches: one clustered map, a Map/List
// switch and a searchable list. Google is always stood in for here: these checks prove the page's own behaviour,
// not that Google draws a real map.
// Writes are limited to accounts and captures made here, and totals are compared
// with what was there before, so other rows in the database are left alone. No
// test edits a rate-limit counter: --checks gives this file its own allowance.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { after, before, test, type TestContext } from "node:test";
import type { Browser, Page } from "playwright";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { LANDING_BEACH_IDS } from "../src/lib/landing-beach.ts";
import { SURF_SPOTS } from "../src/lib/maps/surf-spots.ts";
import { mailLink, redeem, requestLink } from "./lib/browser-email-auth.mts";
import { fixtureMailboxes } from "./lib/fixture-mailboxes.mts";
import { HERO_6_INCLUDED, requireHighlightRows } from "./lib/shaka-expectation.mts";
import { assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { backgroundTab, fakeGoogle, mapsState, MAPS_URL, showTab } from "./lib/fake-google-maps.mts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";

const VIEWPORT = { width: 390, height: 844 };
const FALLBACK = "The map is not available right now. Choose a beach from the list; everything else still works.";
const MAPS = MAPS_URL;
const NOSARA = "playa-nosara-w411846810";
const GUIONES = "playa-guiones-w468979654";
const BURICA = "punta-burica-n7567875499";
const HERMOSA = "playa-hermosa-osa-peninsula-r14207463";

// One disposable stack (plain Postgres, local files, the built app, a local inbox) for the whole file.
let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
// The synthetic mailboxes are cleaned up while the stack is still running.
after(async () => { try { await mailboxes.cleanUp(); } finally { await fx?.stop(); } });

const fixtures = () => ({ guest: fx.stack.db.anon(), sql: fx.sql });

type Totals = { beach_id: string; surfing: number; filming: number; lifetime_minutes: number };
// The 59 beaches of /map in list order: the six placed beaches north to south (Playa Hermosa - Osa Peninsula
// between Dominical and Playa Chaman), then the catalogue spots north to south, each once.
const ORDER = [...new Set<string>([...LANDING_BEACH_IDS, ...SURF_SPOTS.map(({ id }) => id)])];
const PILOTS: Record<string, string> = {
  tamarindo: "Tamarindo", "santa-teresa": "Santa Teresa", dominical: "Dominical", uvita: "Playa Chaman", pavones: "Pavones",
};
const spotOf = (id: string) => SURF_SPOTS.find((spot) => spot.id === id);
const nameOf = (id: string) => PILOTS[id] ?? spotOf(id)!.name;
const positionOf = (id: string) => BEACH_PLACES[id]?.position ?? spotOf(id)!.position;
// A spot's place line (Punta Burica names Panama); the five pilot beaches have none.
const placeOf = (id: string, panama = "Panama") => {
  const spot = spotOf(id);
  return spot ? (spot.country === "PA" ? `${spot.area}, ${spot.province}, ${panama}` : `${spot.area}, ${spot.province}`) : "";
};
const IDS: Record<string, string> = Object.fromEntries(ORDER.map((id) => [nameOf(id), id]));

async function totals() {
  const { data, error } = await fixtures().guest.rpc("beach_activity");
  assert.ifError(error);
  return Object.fromEntries((data as Totals[]).map((row) => [row.beach_id, row]));
}
const summary = (row: Totals, surfing = 0, filming = 0) =>
  `${row.surfing + surfing} surfing · ${row.filming + filming} behind a camera`;

// One emailed link for the whole file; later tests reuse the signed-in cookies.
type Session = { accountId: string; state: Awaited<ReturnType<ReturnType<Page["context"]>["storageState"]>> };
let session: Session | undefined;
const accountFor = (email: string) => fixtures().sql(`select i.account_id from beachhero_private.better_auth_identities i
  join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
const mailboxes = fixtureMailboxes(accountFor, (accountId) => fx.cleanup(accountId));

async function signedInPage(browser: Browser, init?: () => void) {
  const app = localUrl("APP_URL");
  if (!session) {
    const email = mailboxes.next("hero-5");
    const first = await newMobilePage(browser, VIEWPORT);
    await fakeGoogle(first);
    await first.goto(`${app}/map?beach=dominical`);
    await first.getByRole("link", { name: "Sign in to check in", exact: true }).tap();
    await first.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/map?beach=dominical");
    await requestLink(first, email);
    await redeem(first, (await mailLink(fx.inbox, app, email)).link, "/map?beach=dominical");
    await first.waitForURL((url) => url.pathname === "/map");
    await selectedHeading(first, "Dominical").waitFor();
    const accountId = accountFor(email);
    assert.ok(accountId);
    session = { accountId, state: await first.context().storageState() };
    await first.context().close();
  }
  const context = await browser.newContext({
    viewport: VIEWPORT, locale: "en-US", isMobile: true, hasTouch: true, storageState: session.state,
  });
  context.setDefaultTimeout(8_000);
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  await fakeGoogle(page);
  const accountId = session.accountId;
  const rows = () => fixtures().sql(`select coalesce(string_agg(beach_id || ':' || activity, ','), '')
    from beachhero_private.beach_check_ins where account_id = :'id';`, { id: accountId });
  const clearCheckIn = () => fixtures().sql("delete from beachhero_private.beach_check_ins where account_id = :'id';", { id: accountId });
  clearCheckIn();
  return { page, context, rows, accountId };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mapRegion = (page: Page, name = "Map of beaches") => page.getByRole("region", { name, exact: true });
const viewButton = (page: Page, name: string) => page.getByRole("group", { name: /^(Beach selector view|Vista para elegir playa)$/ })
  .getByRole("button", { name, exact: true });
const beachList = (page: Page, name = "Beaches") => page.getByRole("navigation", { name, exact: true });
const searchBox = (page: Page, name = "Search beaches") => page.getByRole("searchbox", { name, exact: true });
const searchStatus = (page: Page) => page.getByRole("search").getByRole("status");
const listItem = (page: Page, name: string) => beachList(page).getByRole("link")
  .filter({ has: page.locator("strong", { hasText: new RegExp(`^${escape(name)}$`) }) });
const rowIds = (page: Page) => beachList(page).getByRole("link")
  .evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("beach")));
const pin = (page: Page, name: string) => mapRegion(page).getByRole("button", { name, exact: true });
const selectedHeading = (page: Page, name: string) => page.getByRole("heading", { level: 2, name, exact: true });
const cameras = (page: Page) => mapsState(page).then(({ cameras }) => cameras);
const mapZoom = (page: Page) => page.locator("[data-surf-map]").getAttribute("data-map-zoom").then(Number);
const markersReady = (page: Page) => mapRegion(page).locator("button").first().waitFor();

// Retries an assertion while the page settles.
async function eventually(check: () => Promise<void>, timeout = 5_000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

// Every marker on the map as drawn: the beaches it stands for, whether it is the selection, its box, and
// whether a tap at its centre reaches it (the map is scrolled to the middle of the window first).
type Marker = { ids: string[]; cluster: boolean; selected: boolean; name: string; label: string; left: number; right: number;
  top: number; bottom: number; width: number; height: number; inside: boolean; hits: boolean };
async function markers(page: Page): Promise<Marker[]> {
  let previous = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    const found = await page.locator("[data-surf-map]").evaluate(async (frame) => {
      frame.scrollIntoView({ block: "center" });
      await document.fonts.ready;
      for (let count = 0; count < 4; count++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const area = frame.getBoundingClientRect();
      return [...frame.querySelectorAll<HTMLButtonElement>("button")].map((button) => {
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return {
          ids: button.dataset.cluster?.split(" ") ?? [button.dataset.beach ?? ""], cluster: button.dataset.cluster !== undefined,
          selected: button.dataset.selected !== undefined || button.getAttribute("aria-pressed") === "true",
          name: button.getAttribute("aria-label") ?? button.textContent ?? "", label: button.textContent ?? "",
          left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height,
          inside: box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom,
          hits: !!hit && button.contains(hit),
        };
      });
    });
    const key = JSON.stringify(found);
    if (key === previous) return found;
    previous = key;
    await page.waitForTimeout(150);
  }
  assert.fail("the map's markers never settled");
}

// The whole coast in view: all 59 beaches counted once (in a count or as their own marker), every marker whole on
// the map, apart from the others, tappable at its centre and at least 44 px, and the selection findable.
async function assertAllInView(page: Page, selected: string, where: string) {
  const all = await markers(page);
  const ids = all.flatMap((marker) => marker.ids);
  assert.equal(ids.length, ORDER.length, `${where}: ${ids.length} beaches on the map`);
  assert.deepEqual([...ids].sort(), [...ORDER].sort(), `${where}: every beach once`);
  for (const item of all) {
    assert.ok(item.inside && item.hits, `${where}: ${item.name} is whole and tappable: ${JSON.stringify(item)}`);
    assert.ok(item.width >= 44 && item.height >= 44, `${where}: ${item.name} is a 44 px target`);
    if (item.cluster) {
      assert.equal(item.label, String(item.ids.length));
      // The count holding the selection says so in its name; no other count does.
      const cue = item.ids.includes(selected) ? ` Includes the selected beach: ${escape(nameOf(selected))}\\.` : "";
      assert.match(item.name, new RegExp(`^${item.ids.length} beaches: .+\\. Press to zoom in\\.${cue}$`));
    }
    for (const other of all) {
      if (other !== item) assert.ok(item.right <= other.left || other.right <= item.left || item.bottom <= other.top || other.bottom <= item.top, `${where}: ${item.name} and ${other.name} do not overlap`);
    }
  }
  const chosen = all.filter((marker) => marker.selected);
  assert.equal(chosen.length, 1, `${where}: one marker shows the selection`);
  assert.ok(chosen[0].ids.includes(selected), `${where}: the selection is ${selected}`);
  return all;
}

async function assertSelected(page: Page, name: string, id: string) {
  await page.waitForURL((url) => url.searchParams.get("beach") === id);
  await selectedHeading(page, name).waitFor();
  await page.waitForFunction((beach) => {
    const chosen = [...document.querySelectorAll('[data-surf-map] button[aria-pressed="true"], [data-surf-map] button[data-selected]')];
    return chosen.length === 1 && (chosen[0].getAttribute("data-beach") === beach
      || (chosen[0].getAttribute("data-cluster") ?? "").split(" ").includes(beach));
  }, id);
}

// Chooses a beach the way a visitor without a map target does: the List, then its row (the map comes back,
// moved to the beach, with its marker focused).
async function pick(page: Page, name: string) {
  if (await viewButton(page, "List").getAttribute("aria-pressed") !== "true") await viewButton(page, "List").click();
  if (await searchBox(page).inputValue()) await searchBox(page).fill("");
  await listItem(page, name).click();
  await page.waitForFunction((id) => document.activeElement?.getAttribute("data-beach") === id
    || document.activeElement?.hasAttribute("data-surf-map"), IDS[name]);
}

// A single beach marker (its own name label or dot) other than the selection, as the map shows it now.
async function otherSingle(page: Page) {
  const button = mapRegion(page).locator('button[data-beach]:not([aria-pressed="true"])').first();
  const id = await button.getAttribute("data-beach");
  assert.ok(id, "another beach has its own marker");
  return { button, id, name: nameOf(id) };
}

test("HERO-35: guests see all 59 beaches on one clustered map and in one searchable list", { timeout: 180_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { guest } = fixtures();
  const before = await totals();
  assert.deepEqual(Object.keys(before).sort(), [...ORDER].sort(), "all 59 beaches have totals");
  assert.equal(ORDER.length, 59);
  assert.equal(Object.keys(IDS).length, 59, "the 59 names are distinct");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const requests: URL[] = [];
  await fakeGoogle(page, requests);
  await page.goto(`${app}/`);
  await page.locator("[data-surf-map] button").first().waitFor();
  await page.getByRole("banner").getByRole("link", { name: "Beaches", exact: true }).tap();
  await page.getByRole("heading", { level: 1, name: "Beach activity", exact: true }).waitFor();
  await selectedHeading(page, "Pavones").waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Beaches", exact: true }).getAttribute("aria-current"), "page");
  await page.getByText("Who is checked in right now on Costa Rica’s Pacific coast", { exact: true }).waitFor();
  await page.getByText("People checked in here right now", { exact: true }).waitFor();
  assert.equal(await page.getByRole("combobox").count(), 0, "guests get no duration picker");
  await page.getByRole("link", { name: "Sign in to check in", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Check in at|Use my location/ }).count(), 0);

  // The map comes first; the list waits behind the List button.
  assert.equal(await viewButton(page, "Map").getAttribute("aria-pressed"), "true");
  assert.equal(await viewButton(page, "List").getAttribute("aria-pressed"), "false");
  assert.equal(await beachList(page).count(), 0);
  await markersReady(page);
  // Google gets only the public beach positions: the page fits all 59 (and nothing else is marked), restricts the
  // map to the Pacific coast, lets the visitor zoom out to 6, styles the base map and uses no demo map id.
  const maps = await mapsState(page);
  const lats = ORDER.map((id) => positionOf(id).lat);
  const lngs = ORDER.map((id) => positionOf(id).lng);
  assert.deepEqual(maps.fits.at(-1)?.bounds, { north: Math.max(...lats), south: Math.min(...lats), east: Math.max(...lngs), west: Math.min(...lngs) });
  // Only this page's map counts: the homepage map the visit began on may still settle before it is removed.
  assert.deepEqual(maps.cameras.filter((camera) => camera.map === maps.options.length - 1), [], "the page opens on all 59, not zoomed to the selection");
  // The homepage map the visit began on was removed with its page; only the newest one is live.
  assert.equal(maps.overlays, 1);
  const options = maps.options.at(-1) as { mapId?: string; minZoom: number; styles: { featureType?: string; stylers: { visibility?: string }[] }[]; gestureHandling: string; restriction: unknown };
  assert.equal(options.mapId, undefined);
  assert.equal(options.minZoom, 6);
  assert.equal(options.gestureHandling, "cooperative");
  assert.ok(options.restriction);
  for (const feature of ["poi", "transit", "road", "administrative.locality"]) {
    assert.ok(options.styles.some((rule) => rule.featureType === feature && rule.stylers.some((style) => style.visibility === "off")), `${feature} is hidden`);
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get("key"), "synthetic-maps-test-key");
  assert.equal(requests[0].searchParams.get("loading"), "async");
  // Credits: the base map's, the catalogue's under the ODbL, and the catalogue to download.
  await page.getByText(/^Beach positions are estimates from © OpenStreetMap contributors\. Surf spot positions: data from OpenStreetMap, under the Open Database License\. Download the surf spot data \(JSON\)$/).waitFor();
  assert.equal(await page.getByRole("link", { name: "Download the surf spot data (JSON)", exact: true }).getAttribute("download"), "cr-pacific.json");

  // At every size the whole coast is in view, with every beach counted once.
  for (const viewport of [{ width: 320, height: 640 }, VIEWPORT, { width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await assertAllInView(page, "pavones", `fit at ${viewport.width}`);
    await assertNoOverflow(page);
  }
  await page.setViewportSize(VIEWPORT);
  await assertAllInView(page, "pavones", "back at 390");

  // The List: 59 rows in the home order, each a link with the name, the place line and the counts.
  await viewButton(page, "List").tap();
  assert.equal(await viewButton(page, "List").getAttribute("aria-pressed"), "true");
  assert.equal(await viewButton(page, "Map").getAttribute("aria-pressed"), "false");
  assert.equal(await page.locator("[data-surf-map]").isHidden(), true);
  assert.equal(await page.getByRole("button", { name: "Recenter map", exact: true }).count(), 0);
  assert.deepEqual(await rowIds(page), ORDER);
  assert.deepEqual(await beachList(page).getByRole("link").allTextContents(),
    ORDER.map((id) => nameOf(id) + placeOf(id) + summary(before[id])));
  assert.equal(await listItem(page, "Pavones").getAttribute("aria-current"), "true");
  assert.equal(await beachList(page).locator("a[aria-current]").count(), 1);
  assert.equal(await listItem(page, "Playa Hermosa - Osa Peninsula").count(), 1, "listed once");

  // Search: accents, case and punctuation do not count; names, areas and provinces match; the list only.
  const search = searchBox(page);
  const expectRows = async (query: string, ids: string[]) => {
    await search.fill(query);
    await eventually(async () => {
      assert.deepEqual(await rowIds(page), ids, `rows for "${query}"`);
      assert.equal(await searchStatus(page).textContent(), `${ids.length} ${ids.length === 1 ? "beach" : "beaches"} found`);
    });
  };
  const where = (test: (spot: (typeof SURF_SPOTS)[number]) => boolean) => ORDER.filter((id) => spotOf(id) && test(spotOf(id)!));
  await expectRows("nosara", [NOSARA]);
  await expectRows("Puerto Jimenez", where((spot) => spot.area === "Puerto Jiménez"));
  assert.equal((await rowIds(page)).length, 5);
  await expectRows("GUANACASTE", where((spot) => spot.province === "Guanacaste"));
  await expectRows("rio claro", ["punta-rio-claro-n2717560854", "rio-claro-rivermouth-w87551421"]);
  await expectRows("ollies", ["ollie-s-point-w469237087"]);
  await expectRows("panama", [BURICA]);
  assert.equal(await listItem(page, "Punta Burica").textContent(), `Punta BuricaBarú, Chiriquí, Panama${summary(before[BURICA])}`);
  await expectRows("zzqx", []);
  await page.getByText("No beaches match “zzqx”. Try another name or area.", { exact: true }).waitFor();
  // The search leaves the map alone, and is still there on the way back.
  await viewButton(page, "Map").tap();
  await assertAllInView(page, "pavones", "map while searching");
  await viewButton(page, "List").tap();
  assert.equal(await search.inputValue(), "zzqx");
  await search.fill("");
  await eventually(async () => assert.equal((await rowIds(page)).length, 59));
  assert.equal(await searchStatus(page).textContent(), "");

  // The search stays at hand while a phone scrolls the long list.
  await page.evaluate(() => window.scrollBy(0, 2_000));
  await eventually(async () => {
    const box = await search.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= VIEWPORT.height, `the search is in view: ${JSON.stringify(box)}`);
  });
  for (const viewport of [{ width: 320, height: 640 }, VIEWPORT, { width: 640, height: 400 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
    const small = await beachList(page).getByRole("link").evaluateAll((links) =>
      links.filter((link) => link.getBoundingClientRect().height < 44).length);
    assert.equal(small, 0, `44px list targets at ${viewport.width}`);
    const views = await page.getByRole("group", { name: "Beach selector view" }).getByRole("button").evaluateAll((buttons) =>
      buttons.filter((button) => button.getBoundingClientRect().height < 44).length);
    assert.equal(views, 0, `44px Map and List at ${viewport.width}`);
  }
  // From 800 px the results scroll in their own pane, as tall as the map.
  await page.setViewportSize({ width: 1280, height: 800 });
  const pane = await beachList(page).evaluate((nav) => ({
    overflow: getComputedStyle(nav).overflowY, scrolls: nav.scrollHeight > nav.clientHeight,
    column: nav.parentElement!.getBoundingClientRect().height, page: document.documentElement.scrollHeight,
  }));
  assert.equal(pane.overflow, "auto");
  assert.ok(pane.scrolls, "the 59 rows scroll inside the pane");
  assert.ok(pane.column >= 320 && pane.column <= 520, `the pane is the map's height: ${pane.column}`);
  await page.setViewportSize(VIEWPORT);

  // A List choice: the map comes back moved to the beach, whose marker takes focus.
  await search.fill("nosara");
  await listItem(page, "Nosara").tap();
  await assertSelected(page, "Nosara", NOSARA);
  assert.equal(await viewButton(page, "Map").getAttribute("aria-pressed"), "true");
  await page.waitForFunction((id) => document.activeElement?.getAttribute("data-beach") === id, NOSARA);
  assert.deepEqual((await cameras(page)).at(-1)?.center, positionOf(NOSARA));
  assert.equal(await pin(page, "Nosara").getAttribute("aria-pressed"), "true");
  // A catalogue beach's quick view: its place, counts, Shakas, footage, marker precision and source.
  await page.getByText("Nicoya, Guanacaste", { exact: true }).first().waitFor();
  const tile = (label: string) => page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
  assert.equal(await tile("Surfing").textContent(), String(before[NOSARA].surfing));
  assert.equal(await tile("Behind a camera").textContent(), String(before[NOSARA].filming));
  await page.getByRole("heading", { name: "Most shakas · Last 12 hours" }).waitFor();
  await page.getByText("Marked on the beach as a whole: the waves can break anywhere along it.", { exact: true }).waitFor();
  await page.getByText("Position from © OpenStreetMap contributors.", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Sign in to check in", exact: true }).waitFor();
  const footage = page.getByRole("link", { name: "Find footage here", exact: true });
  assert.equal(await footage.getAttribute("href"), `/gallery?edit=1&beach=${NOSARA}`);

  // A beach chosen on the map leaves the camera where the visitor put it.
  const moves = (await cameras(page)).length;
  const neighbour = await otherSingle(page);
  await neighbour.button.tap();
  await assertSelected(page, neighbour.name, neighbour.id);
  assert.equal((await cameras(page)).length, moves);

  // A count zooms in (by a tap, then by keyboard, which keeps focus on the map) until its beaches have their own
  // markers; Recenter map shows all 59 again.
  await page.getByRole("button", { name: "Recenter map", exact: true }).tap();
  await assertAllInView(page, neighbour.id, "recentred");
  const countWith = (id: string) => mapRegion(page).locator(`button[data-cluster~="${id}"]`);
  for (let presses = 0; await countWith("tamarindo").count(); presses++) {
    assert.ok(presses < 4, "four presses reach Tamarindo");
    const zoom = await mapZoom(page);
    if (presses === 1) {
      await countWith("tamarindo").focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement?.hasAttribute("data-surf-map"));
    } else await countWith("tamarindo").tap();
    await eventually(async () => assert.ok(await mapZoom(page) > zoom));
    assert.equal((await cameras(page)).at(-1)?.zoom, Math.min(13, zoom + 2));
  }
  await pin(page, "Tamarindo").tap();
  await assertSelected(page, "Tamarindo", "tamarindo");

  // Until HERO-6 is in the tree the page must say it could not load, never
  // claim there are no Shakas. Once it is, the guest query has to work.
  await pick(page, "Playa Chaman");
  await assertSelected(page, "Playa Chaman", "uvita");
  await page.getByRole("heading", { name: "Most shakas · Last 12 hours" }).waitFor();
  if (!HERO_6_INCLUDED) await page.getByText("Could not load the shaka highlight.", { exact: true }).waitFor();
  else if (!requireHighlightRows(await guest.rpc("beach_shaka_highlight", { p_beach_id: "uvita" })).length) {
    await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
  } else await page.getByRole("link", { name: /View (clip|photo)/ }).waitFor();

  // 200% zoom of a 1280 px window (640 css px) and 400% (320): nothing scrolls sideways, map or list.
  for (const viewport of [{ width: 640, height: 400 }, { width: 320, height: 200 }]) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
  }
  await page.setViewportSize(VIEWPORT);

  // The footage link opens the gallery's search on that beach.
  await pick(page, "Punta Burica");
  await assertSelected(page, "Punta Burica", BURICA);
  await page.getByText("Barú, Chiriquí, Panama", { exact: true }).first().waitFor();
  await footage.tap();
  await page.waitForURL((url) => url.pathname === "/gallery" && url.searchParams.get("beach") === BURICA && url.searchParams.get("edit") === "1");
});

test("HERO-5: the list and quick view keep working when Google fails or refuses the key; ?beach= picks the beach", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const offline = await newMobilePage(browser, VIEWPORT);
  await offline.route(MAPS, (route) => route.abort());
  await offline.goto(`${app}/map?beach=dominical`);
  await offline.getByText(FALLBACK, { exact: true }).waitFor();
  // No map to switch to: the list (with its search) is the page.
  assert.equal(await offline.getByRole("group", { name: "Beach selector view" }).count(), 0);
  assert.equal(await beachList(offline).getByRole("link").count(), 59);
  await listItem(offline, "Santa Teresa").tap();
  await offline.waitForURL((url) => url.searchParams.get("beach") === "santa-teresa");
  await selectedHeading(offline, "Santa Teresa").waitFor();
  assert.equal(await listItem(offline, "Santa Teresa").getAttribute("aria-current"), "true");
  await searchBox(offline).fill("manuel");
  await listItem(offline, "Manuel Antonio").tap();
  await selectedHeading(offline, "Manuel Antonio").waitFor();
  assert.equal(await searchBox(offline).inputValue(), "manuel", "the search stays");
  await assertNoOverflow(offline);

  const refused = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(refused);
  await refused.goto(`${app}/map?beach=not-a-beach`);
  await markersReady(refused);
  await selectedHeading(refused, "Pavones").waitFor();
  await refused.evaluate(() => window.gm_authFailure?.());
  await refused.getByText(FALLBACK, { exact: true }).waitFor();
  await listItem(refused, "Playa Chaman").tap();
  await selectedHeading(refused, "Playa Chaman").waitFor();

  // While Google is still on its way the map says so.
  const loading = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(loading, [], { stall: "script" });
  await loading.goto(`${app}/map`);
  await mapRegion(loading).getByRole("status").filter({ hasText: "Loading the map…" }).waitFor();

  // Every catalogue beach opens from its link, keeps it through a reload, and is listed once with the rest.
  const spot = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(spot);
  await spot.goto(`${app}/map?beach=${NOSARA}`);
  await selectedHeading(spot, "Nosara").waitFor();
  await markersReady(spot);
  await assertAllInView(spot, NOSARA, "opened on Nosara");
  assert.deepEqual(await cameras(spot), []);
  await spot.reload();
  await selectedHeading(spot, "Nosara").waitFor();
  await viewButton(spot, "List").tap();
  assert.equal(await beachList(spot).getByRole("link").count(), 59);
  assert.equal(await listItem(spot, "Nosara").getAttribute("aria-current"), "true");
  // Unknown ids, the unplaced Caldera Jetty and inherited object keys open the default.
  for (const id of ["not-a-beach", "caldera-jetty", "toString", "__proto__", ""]) {
    await spot.goto(`${app}/map?beach=${encodeURIComponent(id)}`);
    await selectedHeading(spot, "Pavones").waitFor();
  }
  // Playa Hermosa - Osa Peninsula keeps its catalogue id: one beach, its full name, its place line.
  await spot.goto(`${app}/map?beach=${HERMOSA}`);
  await selectedHeading(spot, "Playa Hermosa - Osa Peninsula").waitFor();
  await spot.getByText("Osa, Puntarenas", { exact: true }).first().waitFor();
  await pick(spot, "Playa Hermosa - Osa Peninsula");
  await assertSelected(spot, "Playa Hermosa - Osa Peninsula", HERMOSA);
  const hermosa = (await markers(spot)).find((marker) => marker.ids.includes(HERMOSA));
  assert.ok(hermosa && !hermosa.cluster && hermosa.inside && hermosa.hits, `its own marker, whole on the map: ${JSON.stringify(hermosa)}`);
});

// Switches a fault of the app's database reads on (see db-fault.mjs), or off with null.
async function fault(scope: Record<string, unknown> | null) {
  await writeFile(`${fx.faultPath}.next`, JSON.stringify(scope), { mode: 0o600 });
  await rename(`${fx.faultPath}.next`, fx.faultPath);
}

test("HERO-35: a count at the closest zoom opens its beaches as a list, by mouse, touch and keyboard", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  // Real beaches all have their own markers by zoom 13; a crowded stand-in coast keeps counts there.
  const open = async (page: Page) => {
    await fakeGoogle(page, [], { crowd: 32 });
    await page.goto(`${app}/map?beach=pavones`);
    await markersReady(page);
  };
  const group = (page: Page) => page.getByRole("region", { name: /^\d+ beaches$/ });
  // Presses the count holding the selection (or, once it is a marker of its own, any count) until the map is at
  // its closest and the count says it opens a list.
  const reachLimit = async (page: Page, press: (button: ReturnType<Page["locator"]>) => Promise<void>) => {
    for (let presses = 0; presses < 6; presses++) {
      const counts = mapRegion(page).locator("button[data-cluster]");
      const target = await counts.and(page.locator("[data-selected]")).count() ? counts.and(page.locator("[data-selected]")) : counts.first();
      const label = await target.getAttribute("aria-label");
      if (label?.includes(". Press to choose a beach.")) return target;
      const zoom = await mapZoom(page);
      await press(target);
      await eventually(async () => assert.ok(await mapZoom(page) > zoom));
    }
    assert.fail("the map never reached its closest zoom");
  };
  const checkGroup = async (page: Page, opener: ReturnType<Page["locator"]>) => {
    const ids = (await opener.getAttribute("data-cluster"))!.split(" ");
    const heading = page.getByRole("heading", { level: 2, name: `${ids.length} beaches`, exact: true });
    await heading.waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "beach-group-heading");
    assert.match((await opener.getAttribute("aria-label"))!, new RegExp(`^${ids.length} beaches: .+\\. Press to choose a beach\\.( Includes the selected beach: [^.]+\\.)?$`));
    const choices = page.locator("button[data-group-beach]");
    assert.deepEqual(await choices.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-group-beach"))), ids);
    for (const box of await choices.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height))) assert.ok(box >= 44);
    const close = page.getByRole("button", { name: "Close beach group", exact: true });
    const closeBox = await close.boundingBox();
    assert.ok(closeBox && closeBox.width >= 44 && closeBox.height >= 44, `the close button is a 44 px target: ${JSON.stringify(closeBox)}`);
    await assertNoOverflow(page);
    return { ids, choices, close, heading };
  };

  // Mouse, on a desktop window.
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  desktop.setDefaultTimeout(8_000);
  await open(desktop);
  const clicked = await reachLimit(desktop, (button) => button.click());
  await clicked.click();
  const mouse = await checkGroup(desktop, clicked);
  await mouse.close.click();
  assert.equal(await group(desktop).count(), 0);
  assert.equal(await desktop.evaluate(() => document.activeElement?.hasAttribute("data-cluster")), true, "focus returns to the count");
  await clicked.click();
  const moves = (await cameras(desktop)).length;
  const other = mouse.ids.find((id) => id !== "pavones")!;
  await desktop.locator(`button[data-group-beach="${other}"]`).click();
  await assertSelected(desktop, nameOf(other), other);
  assert.equal(await desktop.locator(`button[data-group-beach="${other}"]`).getAttribute("aria-pressed"), "true");
  assert.equal((await cameras(desktop)).length, moves, "a choice from the group leaves the map where it is");

  // Touch, on a phone.
  const phone = await newMobilePage(browser, VIEWPORT);
  await open(phone);
  const tapped = await reachLimit(phone, (button) => button.tap());
  await tapped.tap();
  const touch = await checkGroup(phone, tapped);
  const picked = touch.ids.find((id) => id !== "pavones")!;
  await phone.locator(`button[data-group-beach="${picked}"]`).tap();
  await assertSelected(phone, nameOf(picked), picked);
  await touch.close.tap();
  assert.equal(await group(phone).count(), 0);

  // Keyboard: Enter on a count, Tab to close, Enter, and focus is back on the count.
  const keys = await newMobilePage(browser, { width: 320, height: 640 });
  await open(keys);
  const pressed = await reachLimit(keys, async (button) => {
    await button.focus();
    await keys.keyboard.press("Enter");
  });
  await pressed.focus();
  await keys.keyboard.press("Enter");
  const keyboard = await checkGroup(keys, pressed);
  await keys.keyboard.press("Tab");
  assert.equal(await keys.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Close beach group");
  await keys.keyboard.press("Tab");
  assert.equal(await keys.evaluate(() => document.activeElement?.getAttribute("data-group-beach")), keyboard.ids[0]);
  await keys.keyboard.press("Shift+Tab");
  await keys.keyboard.press("Enter");
  assert.equal(await group(keys).count(), 0);
  assert.equal(await keys.evaluate(() => document.activeElement?.hasAttribute("data-cluster")), true, "focus returns to the count");
});

test("HERO-35: check in and out at a catalogue beach; failed reads never show as zero", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const { page, rows } = await signedInPage(browser);
  const before = await totals();
  const status = page.getByRole("region", { name: "Your session" }).getByRole("status");
  const tile = (label: string) => page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");

  await page.goto(`${app}/map?beach=${NOSARA}`);
  await selectedHeading(page, "Nosara").waitFor();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  await page.getByRole("radio", { name: "Surfing", exact: true }).check();
  await page.getByRole("button", { name: "Check in at Nosara", exact: true }).tap();
  await status.filter({ hasText: /You are counted at Nosara as surfing until \d/ }).waitFor();
  assert.equal(rows(), `${NOSARA}:surfing`);
  assert.equal(await tile("Surfing").textContent(), String(before[NOSARA].surfing + 1));
  await viewButton(page, "List").tap();
  assert.equal(await listItem(page, "Nosara").textContent(), `NosaraNicoya, Guanacaste${summary(before[NOSARA], 1, 0)}`);

  // Across the border too.
  await listItem(page, "Punta Burica").tap();
  await assertSelected(page, "Punta Burica", BURICA);
  await page.getByRole("button", { name: "Move to Punta Burica", exact: true }).tap();
  await status.filter({ hasText: "You are counted at Punta Burica" }).waitFor();
  assert.equal(rows(), `${BURICA}:surfing`);
  await viewButton(page, "List").tap();
  assert.equal(await listItem(page, "Nosara").textContent(), `NosaraNicoya, Guanacaste${summary(before[NOSARA])}`);
  await page.getByRole("button", { name: "Check out", exact: true }).tap();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(rows(), "");

  // The person's own check-in cannot be read: say so, and offer no check-in that could double up.
  t.after(() => fault(null));
  await fault({ myCheckIn: true });
  await page.reload();
  await page.getByRole("alert").filter({ hasText: /^Could not load your check-in\. Try again$/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^(Check in at|Move to)/ }).count(), 0);

  // The totals cannot be read: every row and the quick view say so; nothing shows as zero.
  await fault({ activity: true });
  await page.reload();
  await page.getByText("Could not load recent check-ins.", { exact: true }).waitFor();
  assert.equal(await page.locator("dl > div").count(), 0);
  await viewButton(page, "List").tap();
  const texts = await beachList(page).getByRole("link").allTextContents();
  assert.equal(texts.length, 59);
  assert.ok(texts.every((text) => text.endsWith("Counts unavailable")), "no row claims zero");
  await fault(null);
  await page.reload();
  await page.getByRole("button", { name: "Check in at Punta Burica", exact: true }).waitFor();
  await tile("Surfing").waitFor();
});

test("HERO-35: a refresh and a language switch keep the view, the search, the map and the beach", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(page);
  await page.goto(`${app}/map`);
  await markersReady(page);
  await pick(page, "Guiones");
  await assertSelected(page, "Guiones", GUIONES);
  const zoom = await mapZoom(page);
  const moves = (await cameras(page)).length;
  assert.ok(moves > 0);
  await viewButton(page, "List").tap();
  await searchBox(page).fill("rio claro");
  const claro = ORDER.filter((id) => ["punta-rio-claro-n2717560854", "rio-claro-rivermouth-w87551421"].includes(id));
  await eventually(async () => assert.deepEqual(await rowIds(page), claro));

  // Someone checks in at a listed beach; the page's refresh shows it and changes nothing else.
  const before = await totals();
  const person = await fx.account("hero-35-refresh");
  t.after(() => fx.cleanup(person));
  assert.equal((await fx.as(person).rpc("check_in_to_beach", { p_beach_id: claro[0], p_activity: "surfing", p_hours: 2 })).error, null);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await eventually(async () => assert.ok((await listItem(page, nameOf(claro[0])).textContent())?.endsWith(summary(before[claro[0]], 1, 0))));
  assert.equal(await viewButton(page, "List").getAttribute("aria-pressed"), "true");
  assert.equal(await searchBox(page).inputValue(), "rio claro");
  assert.deepEqual(await rowIds(page), claro);
  assert.equal(new URL(page.url()).searchParams.get("beach"), GUIONES);
  assert.equal((await cameras(page)).length, moves, "a refresh does not move the map");
  assert.equal((await fx.as(person).rpc("check_out_of_beach")).error, null);

  // Español: the same view, search and beach, in the other language.
  await page.getByRole("button", { name: "Español", exact: true }).tap();
  await viewButton(page, "Lista").waitFor();
  assert.equal(await viewButton(page, "Lista").getAttribute("aria-pressed"), "true");
  assert.equal(await searchBox(page, "Buscar playas").inputValue(), "rio claro");
  await eventually(async () => assert.equal(await searchStatus(page).textContent(), "2 playas encontradas"));
  await selectedHeading(page, "Guiones").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("beach"), GUIONES);
  await searchBox(page, "Buscar playas").fill("panama");
  await beachList(page, "Playas").getByText("Barú, Chiriquí, Panamá", { exact: true }).waitFor();
  await searchBox(page, "Buscar playas").fill("zzqx");
  await page.getByText("Ninguna playa coincide con «zzqx». Pruebe con otro nombre o zona.", { exact: true }).waitFor();
  await viewButton(page, "Mapa").tap();
  await mapRegion(page, "Mapa de playas").waitFor();
  assert.equal(await mapZoom(page), zoom, "the map is where it was");
  assert.equal((await cameras(page)).length, moves);
  await page.getByRole("button", { name: "Centrar el mapa", exact: true }).tap();
  await mapRegion(page, "Mapa de playas").locator("button[data-cluster]").first().waitFor();
  const labels = await mapRegion(page, "Mapa de playas").locator("button[data-cluster]").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
  for (const label of labels) assert.match(label!, /^\d+ playas: .+\. Presione para acercar el mapa\.( Incluye la playa seleccionada: Guiones\.)?$/);
  assert.equal(labels.filter((label) => label!.endsWith(" Incluye la playa seleccionada: Guiones.")).length,
    await mapRegion(page, "Mapa de playas").locator(`button[data-cluster~="${GUIONES}"]`).count(), "only the count holding Guiones names it");
  for (const viewport of [{ width: 320, height: 640 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
  }
  await page.setViewportSize(VIEWPORT);
  await page.reload();
  await selectedHeading(page, "Guiones").waitFor();
  await page.getByText("Nicoya, Guanacaste", { exact: true }).first().waitFor();
});

// Synthetic accounts and published photos on one beach, removed after the test.
async function shakaFixtures(t: TestContext, count: number) {
  const people: Account[] = [];
  t.after(async () => {
    for (const person of people) await fx.cleanup(person);
  });
  for (let index = 0; index < count; index++) people.push(await fx.account(`hero-5-shaka-${index}`));
  const publish = async (caption: string, kind: "photo" | "clip" = "photo") => {
    const [owner] = people;
    const draft = await fx.draft(owner, { kind, beach: "santa-teresa", capturedOn: "2000-05-01", caption });
    await fx.publish(owner, draft.id);
    return draft.id;
  };
  const react = async (person: number, media: string, active: boolean) => {
    assert.equal((await fx.as(people[person]).rpc("set_capture_shaka", { p_media_id: media, p_active: active })).error, null);
  };
  return { people, publish, react };
}

// These register only with HERO-6 in the tree, and then must run in full.
const withShakas: typeof test = ((...args: Parameters<typeof test>) =>
  HERO_6_INCLUDED ? test(...args) : undefined) as typeof test;

// The beach must be free of other Shakas. Refuse, writing nothing, if not.
async function requireQuietBeach() {
  assert.deepEqual(requireHighlightRows(await fixtures().guest.rpc("beach_shaka_highlight", { p_beach_id: "santa-teresa" })), [],
    "Refusing: Santa Teresa already has Shakas here. Use a disposable database.");
}

withShakas("HERO-5: the quick view shows the beach's real Shaka winner", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { sql } = fixtures();
  await requireQuietBeach();
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(page);
  const open = () => page.goto(`${app}/map?beach=santa-teresa`);

  const { people, publish, react } = await shakaFixtures(t, 2);
  const winner = await publish(`Winning wave ${randomUUID()}`);
  const other = await publish("Quieter wave");

  await open();
  await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
  await react(1, other, true);
  await open();
  await page.getByRole("link", { name: /Quieter wave .*1 shaka · View photo/ }).waitFor();
  await react(0, winner, true);
  await react(1, winner, true);
  await open();
  const link = page.getByRole("link", { name: /Winning wave .*2 shakas · View photo/ });
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), `/media/${winner}`);
  await page.waitForFunction((id) =>
    (document.querySelector(`a[href="/media/${id}"] img`) as HTMLImageElement | null)?.naturalWidth, winner);
  await assertNoOverflow(page);
  await link.tap();
  await page.waitForURL((url) => url.pathname === `/media/${winner}`);
  await page.getByText("2 Shakas", { exact: true }).waitFor();

  // Removing reactions changes the ranking; removing all of one leaves the other.
  await react(0, winner, false);
  await react(1, winner, false);
  await open();
  await page.getByRole("link", { name: /Quieter wave .*1 shaka · View photo/ }).waitFor();
  await react(1, other, false);
  await open();
  await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
  await react(0, winner, true);

  // Only this test's reactors on this test's captures are aged.
  sql(`update beachhero_private.shaka_reactions set reacted_at = reacted_at - interval '13 hours'
    where media_id = any(pg_catalog.string_to_array(:'media', ',')::uuid[])
      and account_id = any(pg_catalog.string_to_array(:'accounts', ',')::uuid[]);`,
  { media: `${winner},${other}`, accounts: people.map(({ id }) => id).join(",") });
  await open();
  await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: /View (clip|photo)/ }).count(), 0);

  // A winning clip is a labelled tile: the map never asks for the video.
  const clip = await publish("Winning clip", "clip");
  await react(1, clip, true);
  const media: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes(clip) && request.url().includes("/api/media/")) media.push(request.url());
    if (request.url().includes("/storage/v1/")) media.push(request.url());
  });
  await page.goto(`${app}/map?beach=santa-teresa`, { waitUntil: "networkidle" });
  const tile = page.getByRole("link", { name: /Clip Winning clip .*1 shaka · View clip/ });
  await tile.waitFor();
  assert.equal(await page.locator("video").count(), 0);
  assert.deepEqual(media, []);
  await tile.tap();
  await page.waitForURL((url) => url.pathname === `/media/${clip}`);
  await page.locator(`video[src="/api/media/${clip}"]`).waitFor();
});
withShakas("HERO-5: a failed highlight read is an error, never an empty beach", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const fault = process.env.BEACHHERO_TEST_SHAKA_FAULT;
  assert.ok(fault, "Run through --checks, which provides the isolated Shaka read fault");
  requireHighlightRows(await fixtures().guest.rpc("beach_shaka_highlight", { p_beach_id: "uvita" }));
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(page);
  await writeFile(fault, JSON.stringify({ highlightBeach: "uvita" }));
  t.after(() => writeFile(fault, "null"));
  await page.goto(`${app}/map?beach=uvita`);
  await page.getByText("Could not load the shaka highlight.", { exact: true }).waitFor();
  assert.equal(await page.getByText("No shakas here in the last 12 hours.").count(), 0);
  assert.equal(await page.locator("dl > div").count(), 2, "check-in totals still show");
  assert.ok((await readFile(`${fault}.log`, "utf8")).split("\n").includes("highlight"), "the fault was applied");
  await writeFile(fault, "null");
  await page.getByRole("link", { name: "Try again", exact: true }).tap();
  await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
});

test("HERO-5: sign in, confirm, change, move and leave; location only suggests", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { sql } = fixtures();
  const browser = await launchTestBrowser(t);
  const { page, context, rows, accountId } = await signedInPage(browser);
  const sent: string[] = [];
  page.on("request", (request) => sent.push(`${request.url()} ${request.postData() ?? ""}`));
  const before = await totals();
  await page.goto(`${app}/map?beach=dominical`);
  await selectedHeading(page, "Dominical").waitFor();

  const region = page.getByRole("region", { name: "Your session" });
  const status = region.getByRole("status");
  const locate = page.getByRole("button", { name: "Use my location to suggest a beach", exact: true });
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: "geolocation" })).state), "prompt");

  // Denied: the browser refuses, and the person still chooses by hand.
  await context.clearPermissions();
  await page.evaluate(() => {
    navigator.geolocation.getCurrentPosition = (_ok, fail) =>
      fail?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError);
  });
  await locate.tap();
  await page.getByText("Location access is off. Choose your beach from the list.", { exact: true }).waitFor();
  await pick(page, "Pavones");
  await selectedHeading(page, "Pavones").waitFor();

  // Granted: a coarse reading, a reading away from every beach, then one on Tamarindo.
  await context.grantPermissions(["geolocation"], { origin: app });
  const [latitude, longitude] = BEACH_PLACES.tamarindo.outline![0];
  await context.setGeolocation({ latitude, longitude, accuracy: 2_000 });
  await page.reload();
  await page.getByText("Your location is not precise enough to suggest a beach. Choose your beach from the list.", { exact: true }).waitFor();
  await context.setGeolocation({ latitude: 9.9281, longitude: -84.0907, accuracy: 10 });
  await locate.tap();
  await page.getByText("You do not appear to be at a beach we can detect. Choose your beach from the list.", { exact: true }).waitFor();
  await context.setGeolocation({ latitude, longitude, accuracy: 12 });
  sent.length = 0;
  await locate.tap();
  await page.getByText("You appear to be at Tamarindo. This is an estimate: nothing is counted until you check in.", { exact: true }).waitFor();
  // The suggestion alone changes neither the address, the page nor the map.
  const moves = (await cameras(page)).length;
  assert.equal(new URL(page.url()).searchParams.get("beach"), "pavones");
  await selectedHeading(page, "Pavones").waitFor();
  assert.equal((await cameras(page)).length, moves);
  assert.ok(!sent.some((request) => request.includes("tamarindo")), "the suggestion is not sent anywhere");
  await page.getByRole("button", { name: "Show Tamarindo", exact: true }).tap();
  await assertSelected(page, "Tamarindo", "tamarindo");
  assert.equal(rows(), "", "showing a suggestion never counts anyone");

  const confirm = page.getByRole("button", { name: "Check in at Tamarindo", exact: true });
  await page.getByRole("radio", { name: "Surfing", exact: true }).check();
  await confirm.tap();
  await status.filter({ hasText: /You are counted at Tamarindo as surfing until \d/ }).waitFor();
  assert.equal(rows(), "tamarindo:surfing");
  const tile = (label: string) => page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
  assert.equal(await tile("Surfing").textContent(), String(before.tamarindo.surfing + 1));
  assert.equal(await tile("Behind a camera").textContent(), String(before.tamarindo.filming));
  await viewButton(page, "List").tap();
  assert.ok((await listItem(page, "Tamarindo").textContent())?.includes(summary(before.tamarindo, 1, 0)));
  for (const request of sent) {
    for (const value of [latitude, longitude]) {
      assert.ok(!request.includes(String(value)), "the device position never leaves the page");
    }
  }

  await page.getByRole("radio", { name: "Behind a camera", exact: true }).check();
  await page.getByRole("button", { name: "Update or renew at Tamarindo", exact: true }).tap();
  await status.filter({ hasText: "as behind a camera" }).waitFor();
  assert.equal(rows(), "tamarindo:filming");
  assert.equal(await page.getByRole("radio", { name: "Behind a camera", exact: true }).isChecked(), true);

  await context.clearPermissions();
  await pick(page, "Playa Chaman");
  await page.getByRole("button", { name: "Move to Playa Chaman", exact: true }).tap();
  await status.filter({ hasText: "You are counted at Playa Chaman" }).waitFor();
  assert.equal(rows(), "uvita:filming");
  await viewButton(page, "List").tap();
  assert.ok((await listItem(page, "Tamarindo").textContent())?.includes(summary(before.tamarindo)));

  for (const viewport of [{ width: 320, height: 640 }, { width: 1440, height: 900 }, VIEWPORT]) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
  }

  // An expired check-in is not presented as current.
  sql("update beachhero_private.beach_check_ins set expires_at = now() - interval '1 second' where account_id = :'id';", { id: accountId });
  await page.reload();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await tile("Behind a camera").textContent(), String((await totals()).uvita.filming));

  await page.getByRole("button", { name: "Check in at Playa Chaman", exact: true }).tap();
  await status.filter({ hasText: "You are counted at Playa Chaman as surfing" }).waitFor();
  await page.getByRole("button", { name: "Check out", exact: true }).tap();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Check out", exact: true }).count(), 0);
  assert.equal(rows(), "");
});

withShakas("HERO-5: a person adds and removes a Shaka and the map follows", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  await requireQuietBeach();
  const browser = await launchTestBrowser(t);
  const { page } = await signedInPage(browser);
  const { publish, react } = await shakaFixtures(t, 1);
  const capture = await publish("Tapped wave");
  await react(0, capture, true);
  const highlighted = (count: string) => page.getByRole("link", { name: new RegExp(`Tapped wave .*${count} · View photo`) });
  const shaka = page.getByRole("button", { name: "Shaka" });
  await page.goto(`${app}/map?beach=santa-teresa`);
  await highlighted("1 shaka").tap();
  await shaka.tap();
  await page.getByText("2 Shakas", { exact: true }).waitFor();
  // Going back must not show the count from before the reaction.
  await page.goBack();
  await highlighted("2 shakas").tap();
  await page.getByRole("button", { name: "Shaka", pressed: true }).tap();
  await page.getByText("1 Shaka", { exact: true }).waitFor();
  await page.goBack();
  await highlighted("1 shaka").waitFor();
  await react(0, capture, false);
  await page.reload();
  await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
});

// Location and permission answers are held until the test releases them.
function holdLocation() {
  type Held = { positions: PositionCallback[]; permissions: ((status: { state: string }) => void)[] };
  const held: Held = { positions: [], permissions: [] };
  (window as unknown as { __geo: Held }).__geo = held;
  navigator.geolocation.getCurrentPosition = (ok) => {
    held.positions.push(ok);
  };
  navigator.permissions.query = () => new Promise((resolve) => {
    held.permissions.push(resolve as (status: { state: string }) => void);
  });
  let hidden = false;
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  (window as unknown as { __hide: (value: boolean) => void }).__hide = (value) => {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  };
}

function delayed(page: Page) {
  type Geo = { positions: PositionCallback[]; permissions: ((status: { state: string }) => void)[] };
  const [latitude, longitude] = BEACH_PLACES.tamarindo.outline![0];
  return {
    lookups: () => page.evaluate(() => (window as unknown as { __geo: Geo }).__geo.positions.length),
    asked: () => page.waitForFunction(() => (window as unknown as { __geo: Geo }).__geo.permissions.length > 0),
    grant: () => page.evaluate(async () => {
      for (const resolve of (window as unknown as { __geo: Geo }).__geo.permissions) resolve({ state: "granted" });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }),
    // Answer the newest lookup as if the person were on Tamarindo.
    answer: () => page.evaluate(async ([lat, lng]) => {
      (window as unknown as { __geo: Geo }).__geo.positions.at(-1)!(
        { coords: { latitude: lat, longitude: lng, accuracy: 12 } } as GeolocationPosition);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }, [latitude, longitude]),
    hide: (value: boolean) => page.evaluate((next) => (window as unknown as { __hide: (v: boolean) => void }).__hide(next), value),
    cameras: () => cameras(page).then((moves) => moves.map(({ center }) => center)),
  };
}

test("HERO-5: late permission and location answers never override the person", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const { page } = await signedInPage(browser, holdLocation);
  const geo = delayed(page);
  const locate = page.getByRole("button", { name: "Use my location to suggest a beach", exact: true });
  const show = page.getByRole("button", { name: "Show Tamarindo", exact: true });
  const suggestion = page.getByText(/You appear to be at/);
  const beach = () => new URL(page.url()).searchParams.get("beach");
  const open = async () => {
    await page.goto(`${app}/map?beach=dominical`);
    await markersReady(page);
    await geo.asked();
  };
  const dropped = async () => {
    assert.equal(await suggestion.count(), 0);
    assert.equal(await show.count(), 0);
    assert.equal(await locate.getAttribute("aria-disabled"), null, "a new lookup can be started");
  };

  // An explicit link stays, even when the automatic lookup answers late.
  await open();
  await geo.grant();
  assert.equal(await geo.lookups(), 1);
  await geo.answer();
  await show.waitFor();
  assert.equal(beach(), "dominical");
  await selectedHeading(page, "Dominical").waitFor();
  assert.deepEqual(await geo.cameras(), []);

  // So does a deliberate choice from the list, or a beach on the map, made while waiting.
  await locate.tap();
  await pick(page, "Pavones");
  await assertSelected(page, "Pavones", "pavones");
  await geo.answer();
  await dropped();
  assert.equal(beach(), "pavones");
  assert.deepEqual(await geo.cameras(), [BEACH_PLACES.pavones.position]);

  await locate.tap();
  const neighbour = await otherSingle(page);
  await neighbour.button.tap();
  await assertSelected(page, neighbour.name, neighbour.id);
  await geo.answer();
  await dropped();
  assert.equal(beach(), neighbour.id);
  assert.deepEqual(await geo.cameras(), [BEACH_PLACES.pavones.position], "a beach chosen on the map leaves the map where it is");

  // Hiding the tab and returning drops the pending answer.
  await locate.tap();
  await geo.hide(true);
  await geo.hide(false);
  await geo.answer();
  await dropped();
  assert.equal(beach(), neighbour.id);

  // A permission answer after hide and return starts nothing.
  await open();
  await geo.hide(true);
  await geo.hide(false);
  await geo.grant();
  assert.equal(await geo.lookups(), 0);
  await dropped();

  // Nor does one that arrives after another beach was chosen.
  await open();
  await pick(page, "Tamarindo");
  await assertSelected(page, "Tamarindo", "tamarindo");
  await geo.grant();
  assert.equal(await geo.lookups(), 0);

  // Leaving the map drops both: nothing navigates back.
  await open();
  await locate.tap();
  await page.getByRole("banner").getByRole("link", { name: "Footage", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/gallery");
  await geo.grant();
  await geo.answer();
  assert.equal(await geo.lookups(), 1);
  assert.equal(new URL(page.url()).pathname, "/gallery");
});

test("HERO-5: keyboard focus survives location, check-in and checkout without duplicates", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const { page, rows } = await signedInPage(browser, holdLocation);
  const geo = delayed(page);

  // Server actions are held until released, and counted.
  let posts = 0;
  let release: () => void = () => undefined;
  let gate: Promise<void> | undefined;
  await page.route(`${app}/map**`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    await gate;
    return route.continue();
  });
  const hold = () => {
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  };

  const focused = () => page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return "body";
    if (element instanceof HTMLInputElement) return `radio ${element.value}`;
    if (element instanceof HTMLSelectElement) return `hours ${element.value}`;
    return element.textContent?.trim() ?? element.tagName;
  });
  const tabTo = async (name: string) => {
    for (let presses = 0; presses < 60; presses++) {
      await page.keyboard.press("Tab");
      if (await focused() === name) return;
    }
    assert.fail(`Tab never reached ${name}`);
  };
  const expectFocus = async (name: string | RegExp) => {
    const found = await focused();
    if (typeof name === "string") assert.equal(found, name);
    else assert.match(found, name);
  };
  const status = page.getByRole("region", { name: "Your session" }).getByRole("status");
  const settled = async (text: string) => {
    await status.filter({ hasText: text }).waitFor();
    await page.waitForFunction(() => !document.querySelector('button[aria-disabled="true"]'));
  };
  const posted = async (count: number) => {
    for (let wait = 0; wait < 50 && posts < count; wait++) await page.waitForTimeout(100);
    await page.waitForTimeout(300);
    assert.equal(posts, count);
  };

  await page.goto(`${app}/map?beach=pavones`);
  await markersReady(page);

  // Location: repeats while pending are ignored and focus stays.
  await tabTo("Use my location to suggest a beach");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  assert.equal(await geo.lookups(), 1);
  await expectFocus("Use my location to suggest a beach");
  await geo.answer();
  await expectFocus("Use my location to suggest a beach");
  await page.keyboard.press("Tab");
  await expectFocus("Show Tamarindo");
  await page.keyboard.press("Enter");
  await assertSelected(page, "Tamarindo", "tamarindo");
  await expectFocus("Tamarindo");

  // Check in: one request, focus stays on the button that now renews.
  await tabTo("radio surfing");
  await page.keyboard.press("ArrowRight");
  await expectFocus("radio filming");
  await page.keyboard.press("Tab");
  await expectFocus("hours 2");
  await page.keyboard.press("Tab");
  await expectFocus("Check in at Tamarindo");
  hold();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await posted(1);
  await expectFocus("Saving…");
  release();
  await settled("You are counted at Tamarindo as behind a camera");
  await expectFocus("Update or renew at Tamarindo");
  assert.equal(posts, 1);
  assert.equal(rows(), "tamarindo:filming");

  // Check out removes its own button: continue from the status.
  await page.keyboard.press("Tab");
  await expectFocus("Check out");
  hold();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await posted(2);
  await expectFocus("Checking out…");
  release();
  await settled("You are not counted at any beach.");
  await expectFocus("You are not counted at any beach.");
  assert.equal(posts, 2);
  assert.equal(rows(), "");

  // If the person moves on while it runs, focus is not taken back.
  await tabTo("Check in at Tamarindo");
  gate = undefined;
  await page.keyboard.press("Enter");
  await settled("You are counted at Tamarindo");
  await page.keyboard.press("Tab");
  await expectFocus("Check out");
  hold();
  await page.keyboard.press("Enter");
  await posted(4);
  await page.keyboard.press("Shift+Tab");
  const chosen = await focused();
  assert.notEqual(chosen, "Checking out…");
  release();
  await settled("You are not counted at any beach.");
  await expectFocus(/^(Check in at Tamarindo|Update or renew at Tamarindo)$/);
  assert.equal(rows(), "");
});

test("HERO-7: a language switch preserves the live map, location lookup and check-in", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const { page, rows } = await signedInPage(browser, holdLocation);
  const geo = delayed(page);
  const requests: URL[] = [];
  await fakeGoogle(page, requests);
  const route = app + "/map?beach=dominical#beach-quick-view";
  await page.goto(route);
  const region = page.getByRole("region", { name: "Map of beaches" });
  await region.waitFor();
  await markersReady(page);
  const map = await region.elementHandle();
  assert.equal(requests[0]?.searchParams.get("language"), "en");
  assert.equal(requests[0]?.searchParams.get("region"), "CR");

  await page.getByRole("radio", { name: "Behind a camera", exact: true }).check();
  await page.getByRole("button", { name: "Use my location to suggest a beach" }).click();
  await page.getByText("Checking your location on this device…").waitFor();
  const toggle = (name: string) => page.getByRole("button", { name, exact: true });
  await toggle("Español").click();
  await page.getByText("Buscando su ubicación en este dispositivo…").waitFor();
  assert.equal(await geo.lookups(), 1);
  assert.equal(await map?.evaluate((element) => element.isConnected), true);
  await page.getByRole("region", { name: "Mapa de playas" }).waitFor();
  assert.equal(requests.length, 1);
  assert.equal(page.url(), route);
  assert.equal(await page.getByRole("radio", { name: "Con cámara", exact: true }).isChecked(), true);
  await geo.answer();
  await page.getByRole("button", { name: "Mostrar Tamarindo" }).waitFor();
  await toggle("English").click();
  await page.getByRole("button", { name: "Show Tamarindo" }).waitFor();
  assert.equal(await geo.lookups(), 1);
  assert.equal(await page.getByRole("radio", { name: "Behind a camera", exact: true }).isChecked(), true);

  let actionRequests = 0;
  const hold = Promise.withResolvers<void>();
  await page.route(`${app}/map**`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    actionRequests++;
    if (actionRequests === 1) await hold.promise;
    return route.continue();
  });
  const outgoing = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/map");
  await page.getByRole("button", { name: /^(Check in at|Move to|Update or renew at) Dominical$/ }).click();
  try {
    await outgoing;
    await page.getByRole("button", { name: "Saving…" }).waitFor();
    await toggle("Español").click();
  } finally {
    hold.resolve();
  }
  await page.getByRole("status").filter({ hasText: /Su presencia en Dominical está registrada como «con cámara»/ }).waitFor();
  assert.equal(actionRequests, 2, "one check-in and one locale update");
  assert.equal(rows(), "dominical:filming");
  assert.equal(await geo.lookups(), 1);
  assert.equal(await map?.evaluate((element) => element.isConnected), true);
  assert.equal(page.url(), route);

  await page.reload();
  await page.getByRole("region", { name: "Mapa de playas" }).getByRole("button", { name: /^\d+ playas: .+\. Presione para acercar el mapa\.$/ }).first().waitFor();
  assert.equal(requests.at(-1)?.searchParams.get("language"), "es-419");
  assert.equal(requests.at(-1)?.searchParams.get("region"), "CR");
});

test("HERO-5: /map opened in a background tab still draws its beaches when the visitor switches to it", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await backgroundTab(page);
  await fakeGoogle(page);
  await page.goto(`${app}/map?beach=dominical`, { waitUntil: "domcontentloaded" });
  await selectedHeading(page, "Dominical").waitFor();
  await page.waitForTimeout(12_000);
  assert.equal(await page.getByText(FALLBACK, { exact: true }).count(), 0, "a hidden tab is not a failed map");
  assert.equal(await page.getByRole("region", { name: "Map of beaches" }).getByRole("button").count(), 0);
  await showTab(page);
  await mapRegion(page).locator("button").first().waitFor({ timeout: 8_000 })
    .catch(() => { throw new Error("the beaches appear once the tab is shown"); });
  await assertAllInView(page, "dominical", "shown tab");
  assert.equal(await page.getByText(FALLBACK, { exact: true }).count(), 0);
});

test("HERO-5 timers: pick 1–4 or 1–8 hours by phone and keyboard, count down from the database, end on time, in English and Spanish", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { sql } = fixtures();
  const browser = await launchTestBrowser(t);
  const { page, context, accountId } = await signedInPage(browser);
  const before = await totals();
  const saved = () => sql(`select coalesce(string_agg(beach_id || ':' || activity || ':' || hours
    || ':' || round(extract(epoch from expires_at - clock_timestamp()) / 60), ','), '')
    from beachhero_private.beach_check_ins where account_id = :'id';`, { id: accountId });
  const region = page.getByRole("region", { name: "Your session" });
  const status = region.getByRole("status");
  const hours = region.getByLabel("How long are you staying?");
  const radio = (name: string) => region.getByRole("radio", { name, exact: true });
  const choices = () => hours.locator("option").allTextContents();
  const help = (text: string) => region.getByText(`Only the totals are shown. Your check-in ends after ${text}, or when you check out.`, { exact: true });
  const timeLeft = (text: string) => region.getByText(`Time left: ${text}`, { exact: true });
  const tile = (label: string) => page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
  const ready = () => page.waitForFunction(() => !document.querySelector('button[aria-disabled="true"]'));

  await page.goto(`${app}/map?beach=pavones`);
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  await page.getByText("People checked in here right now", { exact: true }).waitFor();

  // Phone: two hours to start with, surfing offers 1–4, a camera 1–8.
  assert.equal(await radio("Surfing").isChecked(), true);
  assert.equal(await hours.inputValue(), "2");
  assert.deepEqual(await choices(), ["1 hour", "2 hours", "3 hours", "4 hours"]);
  await help("2 hours").waitFor();
  await radio("Behind a camera").tap();
  assert.equal(await hours.inputValue(), "2", "a valid choice is kept on a role change");
  assert.deepEqual(await choices(), ["1 hour", "2 hours", "3 hours", "4 hours", "5 hours", "6 hours", "7 hours", "8 hours"]);
  await hours.selectOption("8");
  await help("8 hours").waitFor();
  await radio("Surfing").tap();
  assert.equal(await hours.inputValue(), "4", "8 hours becomes surfing's maximum");
  await help("4 hours").waitFor();
  await radio("Behind a camera").tap();
  assert.equal(await hours.inputValue(), "4", "and stays 4 when going back");
  for (const viewport of [{ width: 320, height: 640 }, VIEWPORT]) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
  }

  // Boundaries through the page: camera 8 hours, surfing 4, camera 1. The countdown is the database's expiry.
  await hours.selectOption("8");
  await page.getByRole("button", { name: "Check in at Pavones", exact: true }).tap();
  await status.filter({ hasText: /You are counted at Pavones as behind a camera until \d/ }).waitFor();
  await timeLeft("8 hours").waitFor();
  assert.equal(saved(), "pavones:filming:8:480");
  assert.equal(await tile("Behind a camera").textContent(), String(before.pavones.filming + 1));
  await radio("Surfing").tap();
  await page.getByRole("button", { name: "Update or renew at Pavones", exact: true }).tap();
  await status.filter({ hasText: "as surfing until" }).waitFor();
  await timeLeft("4 hours").waitFor();
  assert.equal(saved(), "pavones:surfing:4:240");
  await radio("Behind a camera").tap();
  await hours.selectOption("1");
  await page.getByRole("button", { name: "Update or renew at Pavones", exact: true }).tap();
  await status.filter({ hasText: "as behind a camera until" }).waitFor();
  await timeLeft("1 hour").waitFor();
  assert.equal(saved(), "pavones:filming:1:60");
  await ready();

  // A tampered choice is refused by the server and nothing changes.
  await radio("Surfing").tap();
  await hours.evaluate((select: HTMLSelectElement) => { select.options[select.options.length - 1].value = "5"; select.selectedIndex = select.options.length - 1; });
  await page.getByRole("button", { name: "Update or renew at Pavones", exact: true }).tap();
  await region.getByRole("alert").filter({ hasText: "Choose how long: 1 to 4 hours surfing, or 1 to 8 hours behind a camera." }).waitFor();
  assert.equal(saved(), "pavones:filming:1:60");

  // The countdown follows the database: 90 seconds left reads as 2 minutes, then the check-in ends by itself.
  sql("update beachhero_private.beach_check_ins set expires_at = clock_timestamp() + interval '90 seconds' where account_id = :'id';", { id: accountId });
  await page.reload();
  await timeLeft("2 minutes").waitFor();
  sql("update beachhero_private.beach_check_ins set expires_at = clock_timestamp() + interval '4 seconds' where account_id = :'id';", { id: accountId });
  await page.reload();
  await timeLeft("1 minute").waitFor();
  // Keyboard: focus waits on "Check out"; when the check-in ends it continues from the status.
  await region.getByRole("button", { name: "Check out", exact: true }).focus();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor({ timeout: 15_000 });
  assert.equal(await region.getByRole("button", { name: "Check out", exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "status");
  assert.equal(await tile("Behind a camera").textContent(), String((await totals()).pavones.filming));
  assert.equal(await region.getByText(/^Time left/).count(), 0);

  // Keyboard only: arrows choose the role, typing picks the hours, Enter confirms; then Check out.
  await radio("Surfing").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await radio("Behind a camera").isChecked(), true);
  await page.keyboard.press("Tab");
  assert.equal(await hours.evaluate((select) => select === document.activeElement), true);
  await page.keyboard.type("6");
  assert.equal(await hours.inputValue(), "6");
  await help("6 hours").waitFor();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await radio("Surfing").isChecked(), true);
  assert.equal(await hours.inputValue(), "4");
  await page.keyboard.press("Tab");
  await page.keyboard.type("1");
  assert.equal(await hours.inputValue(), "1");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await timeLeft("1 hour").waitFor();
  assert.equal(saved(), "pavones:surfing:1:60");
  await ready();
  await region.getByRole("button", { name: "Check out", exact: true }).focus();
  await page.keyboard.press("Enter");
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(saved(), "");

  // Spanish: the same choices, help and countdown, localized.
  await context.addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
  await page.reload();
  const es = page.getByRole("region", { name: "Su sesión" });
  const horas = es.getByLabel("¿Cuánto tiempo se quedará?");
  await page.getByText("Personas con presencia registrada aquí en este momento", { exact: true }).waitFor();
  assert.equal(await horas.inputValue(), "2");
  assert.deepEqual(await horas.locator("option").allTextContents(), ["1 hora", "2 horas", "3 horas", "4 horas"]);
  await es.getByText("Solo se muestran los totales. Su registro vence después de 2 horas o cuando retire su presencia.", { exact: true }).waitFor();
  await es.getByRole("radio", { name: "Con cámara", exact: true }).tap();
  await horas.selectOption("8");
  await es.getByRole("button", { name: "Registrar su presencia en Pavones", exact: true }).tap();
  await es.getByText("Tiempo restante: 8 horas", { exact: true }).waitFor();
  await es.getByRole("status").filter({ hasText: "está registrada como «con cámara» hasta las" }).waitFor();
  assert.equal(saved(), "pavones:filming:8:480");
  await page.setViewportSize({ width: 320, height: 640 });
  await assertNoOverflow(page);
  await es.getByRole("button", { name: "Retirar su presencia", exact: true }).tap();
  await es.getByRole("status").filter({ hasText: "Su presencia no está registrada en ninguna playa." }).waitFor();
  assert.equal(saved(), "");
});

// The device's date and time run six minutes fast; performance.now() (monotonic) is left alone, as on a real device.
function fastDeviceClock() {
  const offset = 6 * 60_000;
  const RealDate = Date;
  class FastDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as [string]));
    }
    static now() { return RealDate.now() + offset; }
  }
  globalThis.Date = FastDate as DateConstructor;
}

test("HERO-5 timers: a fast device clock neither ends the countdown early nor keeps asking; it still ends on time", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { sql } = fixtures();
  const browser = await launchTestBrowser(t);
  const { page, accountId } = await signedInPage(browser, fastDeviceClock);
  const region = page.getByRole("region", { name: "Your session" });
  const status = region.getByRole("status");
  const refreshes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.headers().rsc === "1" && new URL(request.url()).pathname === "/map") refreshes.push(request.url());
  });

  await page.goto(`${app}/map?beach=uvita`);
  const skew = await page.evaluate(() => Date.now() - (performance.timeOrigin + performance.now()));
  assert.ok(skew > 5 * 60_000, `the device clock is fast by ${skew} ms`);
  await region.getByRole("button", { name: "Check in at Playa Chaman", exact: true }).tap();
  await status.filter({ hasText: "You are counted at Playa Chaman as surfing until" }).waitFor();

  // Two minutes left in the database. The device thinks the expiry passed four minutes ago.
  sql("update beachhero_private.beach_check_ins set expires_at = clock_timestamp() + interval '2 minutes' where account_id = :'id';", { id: accountId });
  await page.reload();
  await region.getByText("Time left: 2 minutes", { exact: true }).waitFor();
  refreshes.length = 0;
  await page.waitForTimeout(8_000);
  assert.equal(await region.getByText("Time left: 2 minutes", { exact: true }).count(), 1, "still counting down from the server's answer");
  assert.ok(await status.filter({ hasText: "You are counted at Playa Chaman" }).count(), "the status stays active");
  assert.equal(await region.getByRole("button", { name: "Check out", exact: true }).count(), 1);
  assert.equal(await region.getByText(/ended/i).count(), 0, "nothing says it ended");
  assert.deepEqual(refreshes, [], "no early or repeated expiry checks");

  // A real end, five seconds away: the page still finds it on time, with one check.
  sql("update beachhero_private.beach_check_ins set expires_at = clock_timestamp() + interval '5 seconds' where account_id = :'id';", { id: accountId });
  await page.reload();
  await region.getByText("Time left: 1 minute", { exact: true }).waitFor();
  refreshes.length = 0;
  await page.waitForTimeout(2_000);
  assert.ok(await status.filter({ hasText: "You are counted at Playa Chaman" }).count(), "still active before the database's expiry");
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor({ timeout: 15_000 });
  assert.ok(refreshes.length >= 1 && refreshes.length <= 2, `${refreshes.length} checks around the expiry`);
  assert.equal(await region.getByRole("button", { name: "Check out", exact: true }).count(), 0);
});

test("HERO-5 timers: a refresh that removes a focused Check out keeps focus in the panel, and never takes it from elsewhere", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { sql } = fixtures();
  const browser = await launchTestBrowser(t);
  const { page, accountId } = await signedInPage(browser);
  const region = page.getByRole("region", { name: "Your session" });
  const status = region.getByRole("status");
  const checkout = region.getByRole("button", { name: "Check out", exact: true });
  const hours = region.getByLabel("How long are you staying?");
  const focused = () => page.evaluate(() => {
    const element = document.activeElement;
    return !element || element === document.body ? "body" : element.getAttribute("role") ?? element.tagName.toLowerCase();
  });
  // Ended elsewhere (another device, or the database), long before this page's own expiry timer.
  const endedElsewhere = () => sql("delete from beachhero_private.beach_check_ins where account_id = :'id';", { id: accountId });
  // What the page does when it comes back into view (the minute poll calls the same refresh).
  const backInView = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const checkIn = async () => {
    await region.getByRole("button", { name: /^(Check in at|Update or renew at) Santa Teresa$/ }).tap();
    await status.filter({ hasText: "You are counted at Santa Teresa" }).waitFor();
    await page.waitForFunction(() => !document.querySelector('button[aria-disabled="true"]'));
  };

  await page.goto(`${app}/map?beach=santa-teresa`);
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();

  // Focus waits on Check out, by keyboard: the refresh removes it, focus continues from the status.
  await checkIn();
  await region.getByText("Time left: 2 hours", { exact: true }).waitFor();
  await checkout.focus();
  endedElsewhere();
  await backInView();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await checkout.count(), 0);
  assert.equal(await focused(), "status");

  // The person had moved on to the duration picker: focus stays there.
  await checkIn();
  await checkout.focus();
  await hours.focus();
  endedElsewhere();
  await backInView();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await focused(), "select", "focus is not taken from another control");

  // Focus on another control the whole time: untouched.
  await checkIn();
  const locate = page.getByRole("button", { name: "Use my location to suggest a beach", exact: true });
  await locate.focus();
  endedElsewhere();
  await backInView();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await locate.evaluate((button) => button === document.activeElement), true);
});

// HERO-35 Round 2 (accessibility). Where the focused List row sits against what sticks over the page: the sticky
// search and the header above it, the phone bar below it (its focus ring reaches 6 px past its box).
async function focusedRow(page: Page) {
  return page.evaluate(() => {
    const link = document.activeElement as HTMLElement;
    const box = link.getBoundingClientRect();
    const stuck = (element: Element | null) => element && ["sticky", "fixed"].includes(getComputedStyle(element).position)
      ? element.getBoundingClientRect() : null;
    const above = [stuck(document.querySelector('[role="search"]')), stuck(document.querySelector(".site-top"))];
    const below = stuck(document.querySelector(".site-nav-phone"));
    let topBand = Math.max(0, ...above.flatMap((rect) => rect ? [rect.bottom] : []));
    let bottomBand = below && below.height ? below.top : innerHeight;
    // From 800px the rows scroll in their own pane, which clips them (and their focus rings) at its padding box.
    const pane = link.closest<HTMLElement>("#beach-list")!;
    if (getComputedStyle(pane).overflowY !== "visible") {
      const inside = pane.getBoundingClientRect().top + pane.clientTop;
      topBand = Math.max(topBand, inside);
      bottomBand = Math.min(bottomBand, inside + pane.clientHeight);
    }
    return {
      href: link.getAttribute("href"), name: link.querySelector("strong")?.textContent ?? link.textContent,
      top: box.top, bottom: box.bottom, topBand, bottomBand,
    };
  });
}

// Tab from the search through all 59 rows, then Shift+Tab back to the first: every row that takes focus is whole
// and clear of the sticky bars, its focus ring too.
async function walkList(page: Page, where: string) {
  const hrefs = await page.locator("#beach-list a").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  assert.equal(hrefs.length, 59, `${where}: 59 rows`);
  await page.locator("#beach-search").focus();
  const problems: string[] = [];
  let worst = Infinity;
  const check = async (index: number, keys: string) => {
    const row = await focusedRow(page);
    assert.equal(row.href, hrefs[index], `${where}: ${keys} reaches row ${index + 1}`);
    worst = Math.min(worst, row.top - 6 - row.topBand, row.bottomBand - row.bottom - 6);
    if (row.top - 6 < row.topBand || row.bottom + 6 > row.bottomBand) problems.push(`${keys} ${row.name}: ${JSON.stringify(row)}`);
  };
  for (let index = 0; index < hrefs.length; index++) {
    await page.keyboard.press("Tab");
    await check(index, "Tab");
  }
  for (let index = hrefs.length - 2; index >= 0; index--) {
    await page.keyboard.press("Shift+Tab");
    await check(index, "Shift+Tab");
  }
  assert.deepEqual(problems, [], `${where}: no focused row is under a sticky bar`);
  return worst;
}

test("HERO-35 Round 2: below 800px a List row that takes focus, by Tab or Shift+Tab, stays clear of the sticky search", { timeout: 300_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const sizes = [
    { width: 320, height: 844 }, { width: 390, height: 844 }, { width: 640, height: 900 },
    { width: 640, height: 900, large: true }, { width: 750, height: 900 },
  ];
  for (const locale of ["en", "es-CR"] as const) {
    for (const { large, ...viewport } of sizes) {
      const where = `${viewport.width}x${viewport.height}${large ? " 200% text" : ""} ${locale}`;
      const page = await newMobilePage(browser, viewport);
      if (locale === "es-CR") await page.context().addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
      await fakeGoogle(page);
      await page.goto(`${app}/map`);
      if (large) await page.addStyleTag({ content: "html { font-size: 200% }" });
      await page.locator("[data-surf-map] button").first().waitFor();
      await viewButton(page, locale === "en" ? "List" : "Lista").click();
      await page.locator("#beach-list a").first().waitFor();
      // The room kept for the search follows its measured height (it grows with the text).
      await eventually(async () => {
        const room = await page.locator("#beach-list").evaluate((nav) => ({
          kept: parseFloat(getComputedStyle(nav.querySelector("a")!).scrollMarginTop),
          search: Math.ceil(document.querySelector('[role="search"]')!.getBoundingClientRect().height),
        }));
        assert.equal(room.kept, room.search + 16, `${where}: scroll-margin-top is the search's height + 16`);
      });
      const worst = await walkList(page, where);
      t.diagnostic(`${where}: 59 rows by Tab and 58 by Shift+Tab, smallest clearance ${worst.toFixed(1)}px`);
      await page.close();
    }
  }
  // From 800px the search does not stick and the rows scroll in their own pane, a little room above them.
  const wide = await newMobilePage(browser, { width: 1280, height: 900 });
  await fakeGoogle(wide);
  await wide.goto(`${app}/map`);
  await markersReady(wide);
  await viewButton(wide, "List").click();
  assert.equal(await wide.locator("#beach-list a").first().evaluate((link) => getComputedStyle(link).scrollMarginTop), "8px");
  await walkList(wide, "1280x900 en");
});

// Contrast of two colours (WCAG relative luminance).
function contrast(a: string, b: string) {
  const luminance = (colour: string) => {
    const channels = colour.startsWith("#") ? [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16))
      : colour.match(/\d+/g)!.slice(0, 3).map(Number);
    const [r, g, b] = channels.map((value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test("HERO-35 Round 2: the count holding the selected beach says so and shows it at 3:1 and in forced colours; modified clicks and the footage link", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  for (const [locale, cue, region] of [
    ["en", "Includes the selected beach: Pavones.", "Map of beaches"],
    ["es-CR", "Incluye la playa seleccionada: Pavones.", "Mapa de playas"],
  ] as const) {
    const page = await newMobilePage(browser, VIEWPORT);
    if (locale === "es-CR") await page.context().addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
    await fakeGoogle(page);
    await page.goto(`${app}/map?beach=pavones`);
    await page.locator("[data-surf-map] button").first().waitFor();
    // Pavones opens inside a count: only that count names it, and it stays a zoom button, not a pressed one.
    const counts = await mapRegion(page, region).locator("button[data-cluster]").evaluateAll((buttons) => buttons.map((button) => ({
      ids: button.getAttribute("data-cluster")!.split(" "), label: button.getAttribute("aria-label") ?? "",
      selected: button.hasAttribute("data-selected"), pressed: button.getAttribute("aria-pressed"),
    })));
    const holding = counts.filter(({ ids }) => ids.includes("pavones"));
    assert.equal(holding.length, 1, `${locale}: Pavones is in a count when the map opens`);
    assert.ok(holding[0].selected && holding[0].label.endsWith(` ${cue}`), `${locale}: ${holding[0].label}`);
    assert.equal(holding[0].pressed, null, `${locale}: no aria-pressed on a count`);
    for (const other of counts.filter(({ ids }) => !ids.includes("pavones"))) {
      assert.ok(!other.selected && !other.label.includes(cue.split(":")[0]), `${locale}: ${other.label}`);
    }
    // The cue follows the selection: once Pavones has a marker of its own, no count names it.
    const count = mapRegion(page, region).locator("button[data-selected]");
    for (let presses = 0; await count.count(); presses++) {
      assert.ok(presses < 4, `${locale}: four presses give Pavones its own marker`);
      const zoom = await mapZoom(page);
      await count.tap();
      await eventually(async () => assert.ok(await mapZoom(page) > zoom));
    }
    assert.equal(await mapRegion(page, region).locator("button[data-cluster~=\"pavones\"]").count(), 0);
    for (const label of await mapRegion(page, region).locator("button[data-cluster]").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")!))) {
      assert.ok(!label.includes(cue.split(":")[0]), `${locale}: ${label}`);
    }
    await page.close();
  }

  // The ring: paper, coral, then Coastal ink outside, at 3:1 or more against the paper, the map and the coral.
  const page = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(page);
  await page.goto(`${app}/map?beach=pavones`);
  await page.locator("[data-surf-map] button").first().waitFor();
  const selectedCount = mapRegion(page).locator("button[data-selected]");
  const rings = [...(await selectedCount.locator("span").evaluate((span) => getComputedStyle(span).boxShadow))
    .matchAll(/(rgba?\([^)]+\)) 0px 0px 0px (\d+)px/g)].map(([, colour, spread]) => ({ colour, spread: Number(spread) }));
  assert.deepEqual(rings, [
    { colour: "rgb(251, 252, 250)", spread: 2 }, { colour: "rgb(255, 107, 107)", spread: 5 }, { colour: "rgb(31, 50, 59)", spread: 7 },
  ]);
  const ink = rings[2].colour;
  // Paper, the base map's water and land, and the map canvas as the audit measured it.
  for (const around of ["#fbfcfa", "#bfe9e5", "#eff3f2", "#bcebe7", "#ff6b6b"]) {
    assert.ok(contrast(ink, around) >= 3, `ink ring against ${around}: ${contrast(ink, around).toFixed(2)}:1`);
  }
  t.diagnostic(`ink ring: ${contrast(ink, "#fbfcfa").toFixed(2)}:1 on paper, ${contrast(ink, "#bcebe7").toFixed(2)}:1 on the map, ${contrast(ink, "#ff6b6b").toFixed(2)}:1 next to coral`);

  // Forced colours drop the rings: a Highlight border and an outline on the count mark it instead, inside the
  // button's own focus outline.
  await page.emulateMedia({ forcedColors: "active" });
  const style = (target: ReturnType<Page["locator"]>) => target.evaluate((element) => {
    const css = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return { border: css.borderTopWidth, outline: css.outlineStyle, outlineWidth: parseFloat(css.outlineWidth),
      offset: parseFloat(css.outlineOffset), shadow: css.boxShadow, half: box.width / 2 };
  });
  const marked = await style(selectedCount.locator("span"));
  assert.equal(marked.shadow, "none");
  assert.deepEqual([marked.border, marked.outline, marked.outlineWidth], ["3px", "solid", 2]);
  const plain = await style(mapRegion(page).locator("button[data-cluster]:not([data-selected]) > span").first());
  assert.deepEqual([plain.border, plain.outline], ["2px", "none"], "an unselected count looks as before");
  await selectedCount.focus();
  const focused = await style(selectedCount);
  assert.equal(focused.outline, "solid");
  assert.ok(marked.half + marked.offset + marked.outlineWidth < focused.half + focused.offset,
    `the count's outline sits inside the button's focus outline: ${JSON.stringify({ marked, focused })}`);
  await page.emulateMedia({ forcedColors: "none" });
  await page.close();

  // A List row opened in a new tab or window (a modifier, or the middle button) leaves this page alone.
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "en-US" });
  t.after(() => context.close());
  const desk = await context.newPage();
  // Tabs and windows the modified clicks open are closed again; only this page matters.
  const opened: Page[] = [];
  context.on("page", (tab) => { opened.push(tab); void tab.close(); });
  desk.setDefaultTimeout(8_000);
  await fakeGoogle(desk);
  await desk.goto(`${app}/map?beach=pavones`);
  await markersReady(desk);
  await viewButton(desk, "List").click();
  const moves = (await cameras(desk)).length;
  const nosara = listItem(desk, "Nosara");
  for (const press of [{ modifiers: ["Control"] }, { modifiers: ["Shift"] }, { modifiers: ["Meta"] }, { modifiers: ["Alt"] }, { button: "middle" }] as const) {
    // Cmd-click opens a new tab on macOS, but Chromium on Linux loads a Meta-click in place: stop that load, so only
    // the page's own handling of the click is left to check.
    if ("modifiers" in press && press.modifiers[0] === "Meta") {
      await desk.evaluate(() => addEventListener("click", (event) => { if (event.metaKey) event.preventDefault(); }, { once: true }));
    }
    await nosara.click(press);
    await desk.waitForTimeout(400);
    const what = JSON.stringify(press);
    assert.equal(await viewButton(desk, "List").getAttribute("aria-pressed"), "true", `${what}: the List stays`);
    assert.equal(new URL(desk.url()).searchParams.get("beach"), "pavones", `${what}: the selection stays`);
    assert.equal((await cameras(desk)).length, moves, `${what}: the map does not move`);
    assert.equal(await nosara.isVisible(), true);
  }
  // A plain click still chooses the beach and shows it on the map.
  await nosara.click();
  await assertSelected(desk, "Nosara", NOSARA);
  assert.equal(await viewButton(desk, "Map").getAttribute("aria-pressed"), "true");

  // "Find footage here" on its own line is a 44px target, in both languages and at phone and desktop widths.
  for (const [locale, name] of [["en", "Find footage here"], ["es-CR", "Buscar fotos y videos de esta playa"]] as const) {
    if (locale === "es-CR") await context.addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
    await desk.goto(`${app}/map?beach=${NOSARA}`);
    const link = desk.getByRole("link", { name, exact: true });
    for (const viewport of [{ width: 320, height: 844 }, VIEWPORT, { width: 1280, height: 900 }]) {
      await desk.setViewportSize(viewport);
      const box = await link.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { height: rect.height, width: rect.width, column: element.parentElement!.getBoundingClientRect().width };
      });
      assert.ok(box.height >= 44, `${locale} ${viewport.width}: ${name} is ${box.height}px tall`);
      assert.ok(box.width <= box.column, `${locale} ${viewport.width}: it fits its column`);
      await assertNoOverflow(desk);
    }
    await desk.setViewportSize(VIEWPORT);
  }
});
