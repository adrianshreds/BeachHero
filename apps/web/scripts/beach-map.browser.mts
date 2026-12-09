// HERO-5 map and check-ins. Google is always stood in for here: these checks
// prove the page's own behaviour, not that Google draws a real map.
// Writes are limited to accounts and captures made here, and totals are compared
// with what was there before, so other rows in the database are left alone. No
// test edits a rate-limit counter: --checks gives this file its own allowance.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { after, before, test, type TestContext } from "node:test";
import type { Browser, Page } from "playwright";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { pinLabel } from "../src/lib/maps/place-pins.ts";
import { mailLink, redeem, requestLink } from "./lib/browser-email-auth.mts";
import { fixtureMailboxes } from "./lib/fixture-mailboxes.mts";
import { HERO_6_INCLUDED, requireHighlightRows } from "./lib/shaka-expectation.mts";
import { assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { backgroundTab, fakeGoogle, mapsState, MAPS_URL, showTab } from "./lib/fake-google-maps.mts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";

const VIEWPORT = { width: 390, height: 844 };
const BEACHES = ["Pavones", "Dominical", "Playa Chaman", "Santa Teresa", "Tamarindo"];
const FALLBACK = "The map is not available right now. Choose a beach from the list; everything else still works.";
const MAPS = MAPS_URL;

// One disposable stack (plain Postgres, local files, the built app, a local inbox) for the whole file.
let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
// The synthetic mailboxes are cleaned up while the stack is still running.
after(async () => { try { await mailboxes.cleanUp(); } finally { await fx?.stop(); } });

const fixtures = () => ({ guest: fx.stack.db.anon(), sql: fx.sql });

type Totals = { beach_id: string; surfing: number; filming: number; lifetime_minutes: number };
const IDS: Record<string, string> = {
  Pavones: "pavones", Dominical: "dominical", "Playa Chaman": "uvita", "Santa Teresa": "santa-teresa", Tamarindo: "tamarindo",
  "Playa Hermosa - Osa Peninsula": "playa-hermosa-osa-peninsula-r14207463",
};
// The check-in beaches north to south, as the list shows them: the pilot five and Playa Hermosa - Osa Peninsula
// (20261216000000_playa_hermosa_osa_check_in.sql) between Dominical and Playa Chaman.
const LIST = ["Tamarindo", "Santa Teresa", "Dominical", "Playa Hermosa - Osa Peninsula", "Playa Chaman", "Pavones"];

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

const beachList = (page: Page) => page.getByRole("navigation", { name: "Beaches", exact: true });
const listItem = (page: Page, name: string) => beachList(page).getByRole("link", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) });
const pin = (page: Page, name: string) =>
  page.getByRole("region", { name: "Map of beaches" }).getByRole("button", { name, exact: true });
const selectedHeading = (page: Page, name: string) => page.getByRole("heading", { level: 2, name, exact: true });

async function assertSelected(page: Page, name: string, id: string) {
  await page.waitForURL((url) => url.searchParams.get("beach") === id);
  await selectedHeading(page, name).waitFor();
  assert.equal(await listItem(page, name).getAttribute("aria-current"), "true");
  assert.equal(await beachList(page).locator("a[aria-current]").count(), 1);
  await page.waitForFunction((label) => {
    const chosen = [...document.querySelectorAll('[data-selected="true"]')];
    return chosen.length === 1 && chosen[0].textContent === label;
  }, pinLabel(name));
}

test("HERO-5: guests use synchronized, keyboard-operable pins and list on phone and desktop", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { guest } = fixtures();
  const before = await totals();
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const requests: URL[] = [];
  await fakeGoogle(page, requests);
  await page.goto(`${app}/`);
  await page.getByRole("banner").getByRole("link", { name: "Beaches", exact: true }).tap();
  await page.getByRole("heading", { level: 1, name: "Beach activity", exact: true }).waitFor();
  await selectedHeading(page, "Pavones").waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Beaches", exact: true }).getAttribute("aria-current"), "page");
  for (const name of BEACHES) {
    assert.equal(await listItem(page, name).textContent(), name + summary(before[IDS[name]]));
  }
  await page.getByText("Who is checked in right now on Costa Rica’s Pacific coast", { exact: true }).waitFor();
  await page.getByText("People checked in here right now", { exact: true }).waitFor();
  await page.getByText("Each person chooses up to 4 hours surfing or 8 hours behind a camera, and can check out sooner.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("combobox").count(), 0, "guests get no duration picker");
  await page.getByRole("link", { name: "Sign in to check in", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Check in at|Use my location/ }).count(), 0);

  await pin(page, "Dominical").waitFor();
  // The long name keeps its full accessible name; the pin shows the short one so it fits a phone map.
  assert.equal(await pin(page, "Playa Hermosa - Osa Peninsula").textContent(), "Playa Hermosa");
  // Google gets only the public beach positions: the page fits the six beaches (and nothing else is
  // marked), restricts the map to the Pacific coast, styles the base map and uses no demo map id.
  const maps = await mapsState(page);
  const ids = Object.values(IDS);
  const lats = ids.map((id) => BEACH_PLACES[id].position.lat);
  const lngs = ids.map((id) => BEACH_PLACES[id].position.lng);
  assert.deepEqual(maps.fits.at(-1)?.bounds, { north: Math.max(...lats), south: Math.min(...lats), east: Math.max(...lngs), west: Math.min(...lngs) });
  // The homepage map the visit began on was removed with its page; only the newest one is live.
  assert.equal(maps.overlays, 1);
  const options = maps.options.at(-1) as { mapId?: string; styles: { featureType?: string; stylers: { visibility?: string }[] }[]; gestureHandling: string; restriction: unknown };
  assert.equal(options.mapId, undefined);
  assert.equal(options.gestureHandling, "cooperative");
  assert.ok(options.restriction);
  for (const feature of ["poi", "transit", "road", "administrative.locality"]) {
    assert.ok(options.styles.some((rule) => rule.featureType === feature && rule.stylers.some((style) => style.visibility === "off")), `${feature} is hidden`);
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get("key"), "synthetic-maps-test-key");
  assert.equal(requests[0].searchParams.get("loading"), "async");
  // The two beaches that nearly coincide keep labels with separate touch targets, and every label stays on the map.
  const [dominicalBox, uvitaBox] = await Promise.all([pin(page, "Dominical").boundingBox(), pin(page, "Playa Chaman").boundingBox()]);
  assert.ok(dominicalBox && uvitaBox);
  assert.ok(dominicalBox.y + dominicalBox.height + 8 <= uvitaBox.y || uvitaBox.y + uvitaBox.height + 8 <= dominicalBox.y
    || dominicalBox.x + dominicalBox.width + 8 <= uvitaBox.x || uvitaBox.x + uvitaBox.width + 8 <= dominicalBox.x,
  "the two nearby labels have separate touch targets");
  const frame = await page.getByRole("region", { name: "Map of beaches" }).boundingBox();
  assert.ok(frame);
  for (const button of await page.getByRole("region", { name: "Map of beaches" }).getByRole("button").all()) {
    const box = await button.boundingBox();
    assert.ok(box && box.x >= frame.x && box.x + box.width <= frame.x + frame.width && box.y >= frame.y && box.y + box.height <= frame.y + frame.height, `every beach label is fully on the map: ${await button.getAttribute("aria-label") ?? await button.textContent()} ${JSON.stringify(box)} in ${JSON.stringify(frame)}`);
  }

  await pin(page, "Dominical").focus();
  await page.keyboard.press("Enter");
  await assertSelected(page, "Dominical", "dominical");
  // The map moved to Dominical, so its neighbour is still in view and can be tapped.
  await pin(page, "Playa Chaman").tap();
  await assertSelected(page, "Playa Chaman", "uvita");
  await listItem(page, "Tamarindo").focus();
  await page.keyboard.press("Enter");
  await assertSelected(page, "Tamarindo", "tamarindo");
  assert.deepEqual((await mapsState(page)).pans.at(-1), BEACH_PLACES.tamarindo.position);
  // Beaches the map has moved away from have no button to focus or tap; the list still reaches every beach.
  await page.waitForFunction((all) => document.querySelectorAll('[aria-label="Map of beaches"] button').length < all, LIST.length);
  assert.equal(await pin(page, "Tamarindo").count(), 1);
  assert.deepEqual(await beachList(page).getByRole("link").allTextContents().then((texts) => texts.map((text) => LIST.find((name) => text.startsWith(name)))), LIST);
  await listItem(page, "Playa Chaman").tap();
  await assertSelected(page, "Playa Chaman", "uvita");
  await pin(page, "Playa Chaman").waitFor();

  // Until HERO-6 is in the tree the page must say it could not load, never
  // claim there are no Shakas. Once it is, the guest query has to work.
  await page.getByRole("heading", { name: "Most shakas · Last 12 hours" }).waitFor();
  if (!HERO_6_INCLUDED) await page.getByText("Could not load the shaka highlight.", { exact: true }).waitFor();
  else if (!requireHighlightRows(await guest.rpc("beach_shaka_highlight", { p_beach_id: "uvita" })).length) {
    await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
  } else await page.getByRole("link", { name: /View (clip|photo)/ }).waitFor();

  for (const viewport of [{ width: 320, height: 640 }, VIEWPORT, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
    const small = await beachList(page).getByRole("link").evaluateAll((links) =>
      links.filter((link) => link.getBoundingClientRect().height < 44).length);
    assert.equal(small, 0, `44px list targets at ${viewport.width}`);
  }
});

test("HERO-5: the list and quick view keep working when Google fails or refuses the key", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const offline = await newMobilePage(browser, VIEWPORT);
  await offline.route(MAPS, (route) => route.abort());
  await offline.goto(`${app}/map?beach=dominical`);
  await offline.getByText(FALLBACK, { exact: true }).waitFor();
  await listItem(offline, "Santa Teresa").tap();
  await offline.waitForURL((url) => url.searchParams.get("beach") === "santa-teresa");
  await selectedHeading(offline, "Santa Teresa").waitFor();
  await assertNoOverflow(offline);

  const refused = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(refused);
  await refused.goto(`${app}/map?beach=not-a-beach`);
  await pin(refused, "Pavones").waitFor();
  await selectedHeading(refused, "Pavones").waitFor();
  await refused.evaluate(() => window.gm_authFailure?.());
  await refused.getByText(FALLBACK, { exact: true }).waitFor();
  await listItem(refused, "Playa Chaman").tap();
  await selectedHeading(refused, "Playa Chaman").waitFor();

  // A catalogue beach takes clips but not check-ins: the check-in map keeps its six and opens on the default.
  const spot = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(spot);
  await spot.goto(`${app}/map?beach=playa-nosara-w411846810`);
  await selectedHeading(spot, "Pavones").waitFor();
  assert.equal(await beachList(spot).getByRole("link").count(), LIST.length);
  assert.equal(await spot.getByText("Nosara", { exact: true }).count(), 0);
  // Playa Hermosa - Osa Peninsula keeps its catalogue id, so its existing link opens it on the check-in map.
  const hermosa = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(hermosa);
  await hermosa.goto(`${app}/map?beach=playa-hermosa-osa-peninsula-r14207463`);
  await selectedHeading(hermosa, "Playa Hermosa - Osa Peninsula").waitFor();
  // Its selected pin and both neighbours stay whole on a 390 px map (QA of 0983896: the full name ran 83.5 px off).
  await pin(hermosa, "Playa Hermosa - Osa Peninsula").waitFor();
  const hermosaFrame = await hermosa.getByRole("region", { name: "Map of beaches" }).boundingBox();
  assert.ok(hermosaFrame);
  for (const name of ["Dominical", "Playa Hermosa - Osa Peninsula", "Playa Chaman"]) {
    const box = await pin(hermosa, name).boundingBox();
    assert.ok(box && box.x >= hermosaFrame.x && box.x + box.width <= hermosaFrame.x + hermosaFrame.width
      && box.y >= hermosaFrame.y && box.y + box.height <= hermosaFrame.y + hermosaFrame.height, `${name} is fully on the map: ${JSON.stringify(box)} in ${JSON.stringify(hermosaFrame)}`);
  }

  // On a 320 × 640 phone no clean layout exists. As first drawn, before any scroll or tap, every label is still
  // whole on the map, clear of the others and tappable at its centre (review of 98f3608: Pavones was pushed off).
  const narrow = await newMobilePage(browser, { width: 320, height: 640 });
  await fakeGoogle(narrow);
  await narrow.goto(`${app}/map`);
  await pin(narrow, "Pavones").waitFor();
  await pin(narrow, "Playa Hermosa - Osa Peninsula").waitFor();
  const settled = await narrow.getByRole("region", { name: "Map of beaches" }).evaluate(async (frame) => {
    await document.fonts.ready;
    for (let count = 0; count < 30; count++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const area = frame.getBoundingClientRect();
    return [...frame.querySelectorAll("button")].map((button) => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { name: button.getAttribute("aria-label") ?? button.textContent ?? "", left: box.left, right: box.right, top: box.top, bottom: box.bottom,
        inside: box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom, hits: !!hit && button.contains(hit) };
    });
  });
  assert.deepEqual(settled.map((item) => item.name).sort(), [...LIST].sort(), "the six beaches have pins at 320 px");
  for (const item of settled) {
    assert.ok(item.inside && item.hits, `${item.name} is whole and tappable on a 320 px map: ${JSON.stringify(item)}`);
    for (const other of settled) {
      if (other !== item) assert.ok(item.right <= other.left || other.right <= item.left || item.bottom <= other.top || other.bottom <= item.top, `${item.name} and ${other.name} do not overlap at 320 px`);
    }
  }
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
  await listItem(page, "Pavones").tap();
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
  const pans = () => page.evaluate(() => (window as unknown as { __maps: { pans: unknown[] } }).__maps.pans.length);
  assert.equal(new URL(page.url()).searchParams.get("beach"), "pavones");
  await selectedHeading(page, "Pavones").waitFor();
  assert.equal(await pans(), 0);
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
  await listItem(page, "Playa Chaman").tap();
  await page.getByRole("button", { name: "Move to Playa Chaman", exact: true }).tap();
  await status.filter({ hasText: "You are counted at Playa Chaman" }).waitFor();
  assert.equal(rows(), "uvita:filming");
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
    pans: () => page.evaluate(() => (window as unknown as { __maps: { pans: unknown[] } }).__maps.pans),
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
    await pin(page, "Playa Chaman").waitFor();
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
  assert.deepEqual(await geo.pans(), []);

  // So does a deliberate choice from the list, or a pin, made while waiting.
  await locate.tap();
  await listItem(page, "Pavones").tap();
  await assertSelected(page, "Pavones", "pavones");
  await geo.answer();
  await dropped();
  assert.equal(beach(), "pavones");

  await locate.tap();
  await pin(page, "Playa Chaman").tap();
  await assertSelected(page, "Playa Chaman", "uvita");
  await geo.answer();
  await dropped();
  assert.equal(beach(), "uvita");
  assert.deepEqual(await geo.pans(), [BEACH_PLACES.pavones.position, BEACH_PLACES.uvita.position]);

  // Hiding the tab and returning drops the pending answer.
  await locate.tap();
  await geo.hide(true);
  await geo.hide(false);
  await geo.answer();
  await dropped();
  assert.equal(beach(), "uvita");

  // A permission answer after hide and return starts nothing.
  await open();
  await geo.hide(true);
  await geo.hide(false);
  await geo.grant();
  assert.equal(await geo.lookups(), 0);
  await dropped();

  // Nor does one that arrives after another beach was chosen.
  await open();
  await listItem(page, "Tamarindo").tap();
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
  await pin(page, "Pavones").waitFor();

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
  await pin(page, "Tamarindo").waitFor();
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
  await page.getByRole("region", { name: "Mapa de playas" }).getByRole("button", { name: "Tamarindo", exact: true }).waitFor();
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
  await page.waitForFunction((all) => document.querySelectorAll('[aria-label="Map of beaches"] button').length === all, LIST.length, { timeout: 8_000 })
    .catch(() => { throw new Error("the six beaches appear once the tab is shown"); });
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
