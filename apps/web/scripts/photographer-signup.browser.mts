import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createLocalJWKSet, jwtVerify } from "jose";
import { Pool } from "pg";
import type { Page } from "playwright";
import {
  assertDecodedFixturePhoto, assertGuest, assertNoOverflow, launchTestBrowser, localUrl, newMobilePage, searchForm,
} from "./lib/browser-harness.mts";
import { signInFixtureByEmail } from "./lib/email-auth.mts";

const VIEWPORT = { width: 375, height: 844 };
const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const CLIP = fileURLToPath(new URL("./fixtures/synthetic-clip.mp4", import.meta.url));
const PASSWORD_ERROR = "Could not sign in with that password. Use an email link to sign in.";
const NOTICE = /^Check your email for a sign-in link\./;
const PROXY_HEADERS = { "x-forwarded-host": "0.0.0.0:3000", "x-forwarded-proto": "http" };

async function mailLink(mailUrl: string, appUrl: string, email: string, previous?: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const search = new URL("/api/v1/search", mailUrl);
    search.searchParams.set("query", `to:${email}`);
    const results = await fetch(search);
    assert.equal(results.status, 200, "Mailpit search failed");
    const { messages } = await results.json() as { messages: { ID: string }[] };
    const message = messages[0];
    if (message && message.ID !== previous) {
      const detail = await fetch(new URL(`/api/v1/message/${message.ID}`, mailUrl));
      assert.equal(detail.status, 200, "Mailpit lookup failed");
      const { Text, HTML } = await detail.json() as { Text: string; HTML: string };
      const href = Text.match(/https?:\/\/\S+\/auth\/callback\?\S+/)?.[0];
      if (!href) throw new Error("No clickable authentication link");
      const anchor = HTML.match(/href="([^"]+)"/)?.[1];
      if (!anchor || anchor.replaceAll("&amp;", "&") !== href) throw new Error("Missing clickable email button");
      const link = new URL(href);
      assert.equal(link.origin, appUrl);
      return { id: message.ID, link };
    }
    await setTimeout(250);
  }
  throw new Error("The local inbox did not receive the expected message");
}

async function requestLink(page: Page, email: string) {
  const form = page.getByRole("form", { name: "Sign in with an email link" });
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByRole("button", { name: "Send sign-in link" }).tap();
  const notice = form.getByRole("status").filter({ hasText: NOTICE });
  await notice.waitFor();
  return notice.textContent();
}

async function redeem(page: Page, link: URL, destination: string) {
  const callback = "**/auth/callback?token=*";
  await page.route(callback, (route) => route.continue({ headers: { ...route.request().headers(), ...PROXY_HEADERS } }));
  const response = page.waitForResponse((res) => new URL(res.url()).pathname === "/auth/callback");
  try {
    await page.goto(link.href);
    assert.equal((await response).headers().location, destination);
  } catch {
    const actual = await response.then((res) => res.headers().location, () => undefined);
    const path = actual ? new URL(actual, "http://127.0.0.1").pathname : "no redirect";
    throw new Error(`Email callback did not reach the expected route (got ${path})`);
  } finally {
    await page.unroute(callback);
  }
}

async function signOut(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Sign out" }).tap();
  await page.waitForURL((url) => url.pathname === "/");
  await assertGuest(page);
}

async function passwordSignIn(page: Page, email: string, password: string, expectFailure = false) {
  const form = page.getByRole("form", { name: "Sign in with a password" });
  if (!await form.isVisible()) await page.getByText("Use a password", { exact: true }).tap();
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByLabel("Password", { exact: true }).fill(password);
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  if (expectFailure) await form.getByRole("alert").filter({ hasText: PASSWORD_ERROR }).waitFor();
}

async function requestSettingsProof(page: Page) {
  const form = page.getByRole("form", { name: "Verify email for password setup" });
  await form.getByRole("button", { name: "Send verification link" }).tap();
  await form.getByRole("status").filter({ hasText: NOTICE }).waitFor();
}

async function fillPassword(page: Page, value: string, button: string) {
  const form = page.getByRole("form", { name: "Set a password" });
  await form.getByLabel("New password", { exact: true }).fill(value);
  await form.getByLabel("Confirm password", { exact: true }).fill(value);
  await form.getByRole("button", { name: button }).tap();
}

function fixtureDb() {
  const value = process.env.SUPABASE_DB_URL;
  assert.ok(value, "SUPABASE_DB_URL is required for the synthetic ownership fixture");
  const url = new URL(value);
  assert.equal(url.hostname, "127.0.0.1");
  assert.notEqual(url.port, "54322", "Run this test against the disposable preview, not the default stack");
  return new Pool({ connectionString: value, max: 1 });
}

test("HERO-1: local Better Auth signup, return links, Settings-only passwords and published photo", { timeout: 100_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const id = randomUUID();
  const email = `photographer-${id}@example.test`;
  const password = `Synthetic1-${randomUUID()}`;
  const replacement = `Replacement2-${randomUUID()}`;
  const caption = `Better Auth photo ${id}`;
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const guest = await newMobilePage(browser, VIEWPORT);
  const bad = await fetch(`${app}/auth/callback?error=access_denied`, { redirect: "manual", headers: PROXY_HEADERS });
  assert.equal(bad.status, 303);
  assert.equal(bad.headers.get("location"), "/login?next=%2Fupload&error=link");

  await page.goto(`${app}/login?next=%2Fupload%3Ffrom%3Demail`);
  await assertGuest(page);
  await assertNoOverflow(page);
  const notice = await requestLink(page, email);
  const first = await mailLink(mail, app, email);
  await redeem(guest, first.link, "/login?next=%2Fupload&error=link");
  const originalIntent = (await page.context().cookies()).find((cookie) => cookie.name === "bh-link-intent");
  assert.ok(originalIntent, "The initiating browser has a link intent");
  await redeem(page, first.link, "/upload?from=email");
  const upload = page.getByRole("heading", { name: "Upload a photo or clip", exact: true });
  await upload.waitFor();
  await page.reload();
  await upload.waitFor();
  assert.ok((await page.context().cookies()).some((cookie) => cookie.httpOnly && cookie.name.endsWith("session_token")));

  let detail: string | null = null;
  for (const fixture of [
    { file: PHOTO, caption },
    { file: CLIP, caption: `Better Auth clip ${id}` },
  ]) {
    if (detail) await page.goto(`${app}/upload`);
    await page.getByLabel("Photo or short clip", { exact: true }).setInputFiles(fixture.file);
    await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption({ label: "Pavones" });
    await page.getByLabel("Date you shot it", { exact: true }).fill("2000-03-02");
    await page.getByLabel("Caption (optional)", { exact: true }).fill(fixture.caption);
    await page.getByRole("button", { name: "Upload and publish", exact: true }).tap();
    const published = page.getByRole("status").filter({ hasText: /^Published\./ });
    await published.waitFor();
    const href = await published.getByRole("link", { name: "View it", exact: true }).getAttribute("href");
    assert.match(href ?? "", /^\/media\/[\da-f-]{36}$/);
    if (fixture.file === PHOTO) detail = href;
  }

  await signOut(page);
  await page.context().addCookies([originalIntent]);
  await redeem(page, first.link, "/login?next=%2Fupload&error=link");
  await assertGuest(page);
  await page.goto(`${app}/login`);
  await passwordSignIn(page, email, password, true);
  await passwordSignIn(page, `unknown-${id}@example.test`, password, true);

  await page.goto(`${app}/settings`);
  assert.equal(await requestLink(page, email), notice);
  const returning = await mailLink(mail, app, email, first.id);
  await redeem(page, returning.link, "/settings");
  assert.equal(await page.getByRole("form", { name: "Set a password" }).count(), 0);
  await requestSettingsProof(page);
  const settings = await mailLink(mail, app, email, returning.id);
  await redeem(page, settings.link, "/settings");
  await fillPassword(page, "onlyletters", "Enable password sign-in");
  await page.getByRole("alert").filter({ hasText: /Add a number/ }).waitFor();
  await assertNoOverflow(page);
  await fillPassword(page, password, "Enable password sign-in");
  await page.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();

  await signOut(page);
  await page.goto(`${app}/login?next=%2Fsettings`);
  await passwordSignIn(page, email, password);
  await page.waitForURL((url) => url.pathname === "/settings");
  await requestSettingsProof(page);
  const change = await mailLink(mail, app, email, settings.id);
  await redeem(page, change.link, "/settings");
  await fillPassword(page, replacement, "Change password");
  await page.waitForURL((url) => url.pathname === "/login");
  await assertGuest(page);
  await passwordSignIn(page, email, password, true);
  await passwordSignIn(page, email, replacement);
  await page.waitForURL((url) => url.pathname === "/settings");
  await page.goto(`${app}/mod`);
  await page.getByRole("alert").filter({ hasText: "Only moderators can review reports." }).waitFor();
  await signOut(page);

  await guest.goto(`${app}/gallery`);
  const search = searchForm(guest);
  await search.beach.selectOption({ label: "Pavones" });
  await search.date.fill("2000-03-02");
  await search.submit.tap();
  const card = guest.getByRole("link", { name: `View footage: ${caption} (photo)`, exact: true });
  await card.waitFor();
  assert.equal(await card.getAttribute("href"), detail);
  await card.tap();
  await assertGuest(guest);
  await assertDecodedFixturePhoto(guest.getByRole("main").getByRole("img", { name: caption, exact: true }));
});

test("HERO-1: an expired email link leaves the visitor signed out", async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const email = `expired-${randomUUID()}@example.test`;
  const database = process.env.BEACHHERO_AUTH_DB_URL;
  assert.ok(database && new URL(database).hostname === "127.0.0.1");
  const authDb = new Pool({ connectionString: database, max: 1 });
  t.after(() => authDb.end());
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);

  await page.goto(`${app}/login`);
  await requestLink(page, email);
  const { link } = await mailLink(mail, app, email);
  const expired = await authDb.query(`update better_auth.verification
    set "expiresAt" = now() - interval '1 minute'
    where identifier like 'magic-link:%' and value::jsonb->>'email' = $1`, [email]);
  assert.equal(expired.rowCount, 1);
  await redeem(page, link, "/login?next=%2Fupload&error=link");
  await assertGuest(page);
});

test("HERO-1: verified Better Auth session retains a staged legacy UUID and moderator role", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mail = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const db = fixtureDb();
  const authDatabase = process.env.BEACHHERO_AUTH_DB_URL;
  assert.ok(authDatabase && new URL(authDatabase).hostname === "127.0.0.1");
  const identityDb = new Pool({ connectionString: authDatabase, max: 1 });
  t.after(async () => { await Promise.all([db.end(), identityDb.end()]); });
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  assert.ok(serviceKey && publicKey);
  const admin = createClient(api, serviceKey);
  const nativeUser = createClient(api, publicKey, { auth: { persistSession: false } });
  const subject = randomUUID();
  const email = `legacy-${subject}@example.test`;
  const old = await admin.auth.admin.createUser({ email, email_confirm: true, password: `Old1-${randomUUID()}` });
  assert.ifError(old.error);
  assert.ok(old.data.user);
  const owner = old.data.user.id;
  await signInFixtureByEmail(admin, nativeUser, email);
  const draft = randomUUID();
  const path = `${owner}/${draft}.jpg`;
  const caption = `Synthetic prior owner draft ${draft}`;
  assert.ifError((await nativeUser.from("media").insert({ id: draft, beach_id: "pavones", captured_on: "2000-03-02",
    kind: "photo", content_type: "image/jpeg", storage_path: path, caption })).error);
  assert.ifError((await nativeUser.storage.from("media").upload(path, readFileSync(PHOTO), { contentType: "image/jpeg" })).error);

  // Fixture only: an operator pre-stages the mapping to a known subject. The
  // actual email callback still has to verify that synthetic mailbox.
  await identityDb.query('insert into better_auth."user" (id, email, name, "emailVerified", "createdAt", "updatedAt") values ($1, $2, $3, false, now(), now())',
    [subject, email, "Synthetic legacy photographer"]);
  await db.query("insert into beachhero_private.better_auth_identities (issuer, subject, account_id) values ($1, $2, $3)",
    [app, subject, owner]);
  await db.query("update public.profiles set is_moderator = true where id = $1", [owner]);

  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  const other = await newMobilePage(browser, VIEWPORT);
  await other.goto(`${app}/login`);
  const otherEmail = `other-${subject}@example.test`;
  await requestLink(other, otherEmail);
  await redeem(other, (await mailLink(mail, app, otherEmail)).link, "/upload");
  assert.equal((await other.request.get(`${app}/api/media/${draft}`)).status(), 404);

  await page.goto(`${app}/login?next=%2Fme`);
  await requestLink(page, email);
  await redeem(page, (await mailLink(mail, app, email)).link, "/me");
  await page.getByText(caption, { exact: true }).waitFor();
  const file = await page.request.get(`${app}/api/media/${draft}`);
  assert.equal(file.status(), 200);
  assert.deepEqual(await file.body(), readFileSync(PHOTO));
  const persisted = await db.query("select owner_id, storage_path from public.media where id = $1", [draft]);
  assert.deepEqual(persisted.rows, [{ owner_id: owner, storage_path: path }]);
  await page.goto(`${app}/mod`);
  await page.getByRole("heading", { name: "Open reports", exact: true }).waitFor();
  assert.equal(await page.getByText("Only moderators can review reports.").count(), 0);
});

test("HERO-1: discovery validates the dedicated reader's real signed access token", async () => {
  const app = localUrl("APP_URL");
  const response = await fetch(`${app}/.well-known/openid-configuration`);
  assert.equal(response.status, 200);
  const metadata = await response.json();
  assert.equal(metadata.issuer, app);
  assert.equal(metadata.jwks_uri, `${app}/api/auth/jwks`);
  assert.equal(metadata.token_endpoint, `${app}/api/auth/oauth2/token`);
  const clientId = process.env.BEACHHERO_READER_CLIENT_ID;
  const clientSecret = process.env.BEACHHERO_READER_CLIENT_SECRET;
  assert.ok(clientId && clientSecret, "Run with the private preview environment");
  const audience = "https://beachhero-preview.invalid/supabase";
  const reader = await fetch(metadata.token_endpoint, {
    method: "POST", body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId,
      client_secret: clientSecret, scope: "beachhero:published", resource: audience }),
  });
  assert.equal(reader.status, 200);
  const { access_token } = await reader.json();
  const keys = await fetch(metadata.jwks_uri);
  assert.equal(keys.status, 200);
  const { payload } = await jwtVerify(access_token, createLocalJWKSet(await keys.json()), {
    issuer: app, audience, algorithms: ["RS256"],
  });
  assert.equal(payload.client_id, clientId);
  assert.equal(payload.scope, "beachhero:published");
  assert.equal(payload.role, "beachhero_media_reader");
});
