// HERO-5 map and check-ins. Google is always stood in for here: these checks
// prove the page's own behaviour, not that Google draws a real map.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { Pool } from "pg";
import type { Page } from "playwright";
import { BEACH_PLACES } from "../src/lib/beach-geography.ts";
import { storagePathFor } from "../src/lib/media/rules.ts";
import { betterAuthDatabaseUrl, fixtureDatabaseUrl, pinnedFetch } from "../src/lib/loopback-policy.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { mailLink, redeem, requestLink } from "./lib/browser-email-auth.mts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";
import { assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";

const VIEWPORT = { width: 390, height: 844 };
const BEACHES = ["Pavones", "Playa Dominical", "Playa Uvita", "Santa Teresa", "Tamarindo"];
const FALLBACK = "The map is not available right now. Choose a beach from the list; everything else still works.";
const MAPS = "https://maps.googleapis.com/**";

// Just enough of the Maps API: each marker is a focusable button, and every
// value the page hands to Google is recorded.
const FAKE_GOOGLE = `
  window.__maps = { markers: [], pans: [], centers: [] };
  class FakeMap {
    constructor(element, options) { this.element = element; window.__maps.centers.push(options.center); }
    fitBounds(bounds) { window.__maps.bounds = bounds; }
    panTo(position) { window.__maps.pans.push(position); }
  }
  class FakeMarker {
    constructor(options) {
      Object.assign(this, options);
      window.__maps.markers.push({ title: options.title, position: options.position });
      this.button = document.createElement("button");
      this.button.type = "button";
      this.button.setAttribute("aria-label", options.title);
      this.button.append(options.content);
      options.map.element.append(this.button);
    }
    addEventListener(type, listener) { if (type === "gmp-click") this.button.addEventListener("click", listener); }
    set map(value) { if (value) this._map = value; else this.button?.remove(); }
    get map() { return this._map; }
  }
  window.google = { maps: { importLibrary: async (name) =>
    name === "maps" ? { Map: FakeMap } : { AdvancedMarkerElement: FakeMarker } } };
  window.beachheroMapsReady();
`;

async function fakeGoogle(page: Page, requests: URL[] = []) {
  await page.route(MAPS, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ contentType: "text/javascript", body: FAKE_GOOGLE });
  });
}

function fixtures() {
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const database = process.env.SUPABASE_DB_URL ?? "";
  assert.ok(publicKey && serviceKey);
  assert.notEqual(fixtureDatabaseUrl(database).port, "54322", "Run this test against the disposable preview");
  const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(api) } };
  return {
    admin: createClient(api, serviceKey, options),
    client: () => createClient(api, publicKey, options),
    guest: createClient(api, publicKey, options),
    sql: createFixtureSql(database),
  };
}

const beachList = (page: Page) => page.getByRole("navigation", { name: "Beaches", exact: true });
const listItem = (page: Page, name: string) => beachList(page).getByRole("link", { name: new RegExp(`^${name}`) });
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
  }, name);
}

test("HERO-5: guests use synchronized, keyboard-operable pins and list on phone and desktop", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { guest, sql } = fixtures();
  sql("delete from beachhero_private.beach_check_ins;", {});
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const requests: URL[] = [];
  await fakeGoogle(page, requests);
  await page.goto(`${app}/`);
  await page.getByRole("banner").getByRole("link", { name: "Beach activity", exact: true }).tap();
  await page.getByRole("heading", { level: 1, name: "Beach activity", exact: true }).waitFor();
  await selectedHeading(page, "Pavones").waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Beaches", exact: true }).getAttribute("aria-current"), "page");
  for (const name of BEACHES) {
    assert.equal(await listItem(page, name).textContent(), `${name}0 surfing · 0 behind a camera`);
  }
  await page.getByText("People who checked in during the last 2 hours", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Sign in to check in", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Check in at|Use my location/ }).count(), 0);

  await pin(page, "Playa Dominical").waitFor();
  const maps = await page.evaluate(() => (window as unknown as {
    __maps: { markers: { title: string; position: unknown }[] };
  }).__maps);
  const ids = ["pavones", "dominical", "uvita", "santa-teresa", "tamarindo"];
  assert.deepEqual(maps.markers, BEACHES.map((title, index) => ({ title, position: BEACH_PLACES[ids[index]].position })));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get("key"), "synthetic-maps-test-key");

  await pin(page, "Playa Dominical").focus();
  await page.keyboard.press("Enter");
  await assertSelected(page, "Playa Dominical", "dominical");
  await listItem(page, "Tamarindo").focus();
  await page.keyboard.press("Enter");
  await assertSelected(page, "Tamarindo", "tamarindo");
  assert.deepEqual(await page.evaluate(() => (window as unknown as { __maps: { pans: unknown[] } }).__maps.pans.at(-1)),
    BEACH_PLACES.tamarindo.position);
  await pin(page, "Playa Uvita").tap();
  await assertSelected(page, "Playa Uvita", "uvita");
  assert.equal(await page.getByRole("region", { name: "Map of beaches" }).getByRole("button").count(), 5);

  // Until HERO-6's function is in the database the page must say it could not
  // load, never claim there are no Shakas.
  const highlight = await guest.rpc("beach_shaka_highlight", { p_beach_id: "uvita" });
  await page.getByRole("heading", { name: "Most shakas · Last 12 hours" }).waitFor();
  await page.getByText(highlight.error
    ? "Could not load the shaka highlight." : "No shakas here in the last 12 hours.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: /View (clip|photo)/ }).count(), 0);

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
  await listItem(refused, "Playa Uvita").tap();
  await selectedHeading(refused, "Playa Uvita").waitFor();
});

// Synthetic accounts and published photos on one beach, removed after the test.
async function shakaFixtures(t: TestContext, count: number) {
  const { admin, client } = fixtures();
  const people: { id: string; api: ReturnType<typeof client> }[] = [];
  t.after(async () => {
    for (const { id } of people) await deleteAccountAndMedia(admin, id);
  });
  for (let index = 0; index < count; index++) {
    const email = `hero-5-shaka-${randomUUID()}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    assert.ifError(error);
    assert.ok(data.user);
    const api = client();
    people.push({ id: data.user.id, api });
    await signInFixtureByEmail(admin, api, email);
  }
  const publish = async (caption: string) => {
    const [owner] = people;
    const id = randomUUID();
    const path = storagePathFor(owner.id, id, "jpg");
    const bytes = readFileSync(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
    assert.ifError((await owner.api.from("media").insert({
      id, kind: "photo", content_type: "image/jpeg", storage_path: path,
      beach_id: "santa-teresa", captured_on: "2000-05-01", caption,
    })).error);
    assert.ifError((await owner.api.storage.from("media").upload(path, bytes, { contentType: "image/jpeg" })).error);
    assert.equal((await owner.api.rpc("publish_media", { p_media_id: id })).data, "published");
    return id;
  };
  const react = async (person: number, media: string, active: boolean) => {
    assert.ifError((await people[person].api.rpc("set_capture_shaka", { p_media_id: media, p_active: active })).error);
  };
  return { people, publish, react };
}

test("HERO-5: the quick view shows the beach's real Shaka winner, or says it cannot", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const { guest, sql } = fixtures();
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await fakeGoogle(page);
  const open = () => page.goto(`${app}/map?beach=santa-teresa`);

  // Without HERO-6's migration the honest state is a load error. The winner
  // checks below run once the function exists.
  if ((await guest.rpc("beach_shaka_highlight", { p_beach_id: "santa-teresa" })).error) {
    await open();
    await page.getByText("Could not load the shaka highlight.", { exact: true }).waitFor();
    assert.equal(await page.getByText("No shakas here in the last 12 hours.").count(), 0);
    t.diagnostic("beach_shaka_highlight is not in this database; winner rendering was not exercised");
    return;
  }

  const { publish, react } = await shakaFixtures(t, 2);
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

  sql("update beachhero_private.shaka_reactions set reacted_at = reacted_at - interval '13 hours';", {});
  await open();
  await page.getByText("No shakas here in the last 12 hours.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("link", { name: /View (clip|photo)/ }).count(), 0);
});

test("HERO-5: sign in, confirm, change, move and leave; location only suggests", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const { admin, sql } = fixtures();
  sql("delete from beachhero_private.beach_check_ins;", {});
  // This file's one email must not spend the allowance other files measure.
  const authDb = new Pool({ connectionString: betterAuthDatabaseUrl(process.env.BEACHHERO_AUTH_DB_URL ?? "").href, max: 1 });
  const clearBudget = () => authDb.query("delete from better_auth.auth_budget");
  await clearBudget();
  const email = `hero-5-${randomUUID()}@example.test`;
  t.after(async () => {
    const account = sql(`select i.account_id from beachhero_private.better_auth_identities i
      join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
    if (account) await deleteAccountAndMedia(admin, account);
    await clearBudget();
    await authDb.end();
  });
  const rows = () => sql(`select coalesce(string_agg(beach_id || ':' || activity, ','), '')
    from beachhero_private.beach_check_ins;`, {});

  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const context = page.context();
  await fakeGoogle(page);
  const sent: string[] = [];
  page.on("request", (request) => sent.push(`${request.url()} ${request.postData() ?? ""}`));

  await page.goto(`${app}/map?beach=dominical`);
  await page.getByRole("link", { name: "Sign in to check in", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("next") === "/map?beach=dominical");
  await requestLink(page, email);
  await redeem(page, (await mailLink(mail, app, email)).link, "/map?beach=dominical");
  await page.waitForURL((url) => url.pathname === "/map");
  await selectedHeading(page, "Playa Dominical").waitFor();

  const session = page.getByRole("region", { name: "Your session" });
  const status = session.getByRole("status");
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
  await page.waitForURL((url) => url.searchParams.get("beach") === "tamarindo");
  await selectedHeading(page, "Tamarindo").waitFor();
  assert.equal(rows(), "", "a suggestion never counts anyone");

  const confirm = page.getByRole("button", { name: "Check in at Tamarindo", exact: true });
  await page.getByRole("radio", { name: "Surfing", exact: true }).check();
  await confirm.tap();
  await status.filter({ hasText: /You are counted at Tamarindo as surfing until \d/ }).waitFor();
  assert.equal(rows(), "tamarindo:surfing");
  const tile = (label: string) => page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
  assert.equal(await tile("Surfing").textContent(), "1");
  assert.equal(await tile("Behind a camera").textContent(), "0");
  assert.ok((await listItem(page, "Tamarindo").textContent())?.includes("1 surfing · 0 behind a camera"));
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
  await listItem(page, "Playa Uvita").tap();
  await page.getByRole("button", { name: "Move to Playa Uvita", exact: true }).tap();
  await status.filter({ hasText: "You are counted at Playa Uvita" }).waitFor();
  assert.equal(rows(), "uvita:filming");
  assert.ok((await listItem(page, "Tamarindo").textContent())?.includes("0 surfing · 0 behind a camera"));

  for (const viewport of [{ width: 320, height: 640 }, { width: 1440, height: 900 }, VIEWPORT]) {
    await page.setViewportSize(viewport);
    await assertNoOverflow(page);
  }

  // An expired check-in is not presented as current.
  sql("update beachhero_private.beach_check_ins set expires_at = now() - interval '1 second';", {});
  await page.reload();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await tile("Behind a camera").textContent(), "0");

  await page.getByRole("button", { name: "Check in at Playa Uvita", exact: true }).tap();
  await status.filter({ hasText: "You are counted at Playa Uvita as surfing" }).waitFor();
  await page.getByRole("button", { name: "Check out", exact: true }).tap();
  await status.filter({ hasText: "You are not counted at any beach." }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Check out", exact: true }).count(), 0);
  assert.equal(rows(), "");

  if ((await fixtures().guest.rpc("beach_shaka_highlight", { p_beach_id: "santa-teresa" })).error) return;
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
