import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Page } from "playwright";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import {
  assertDecodedFixturePhoto, assertGuest, assertNoOverflow, launchTestBrowser, localUrl, newMobilePage, searchForm,
} from "./lib/browser-harness.mts";

const VIEWPORT = { width: 375, height: 844 };
const DATE = "2000-03-02";
const BEACH = "Pavones";
const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const AUTH_OPTIONS = { auth: { persistSession: false, autoRefreshToken: false } };
const LINK_NOTICE = /^Check your email for a sign-in link\./;
const PASSWORD_REJECTED = "Could not sign in with that password. Use an email link to sign in.";
const INVALID_CREDENTIALS = { code: "invalid_credentials", message: "Invalid login credentials" };
const PROXY_HEADERS = { "x-forwarded-host": "0.0.0.0:3000", "x-forwarded-proto": "http" };

async function cleanUpPhotographer(admin: SupabaseClient, email: string) {
  const perPage = 100;
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    assert.ifError(error);
    const account = data.users.find((user) => user.email === email);
    if (account) {
      await deleteAccountAndMedia(admin, account.id);
      return;
    }
    if (data.users.length < perPage) return;
  }
}

async function readMailLink(mailUrl: string, supabaseUrl: string, appUrl: string, email: string, previous?: string) {
  for (let index = 0; index < 40; index++) {
    const search = new URL("/api/v1/search", mailUrl);
    search.searchParams.set("query", `to:${email}`);
    const results = await fetch(search);
    assert.equal(results.status, 200, "Mailpit search failed");
    const { messages } = await results.json() as { messages: { ID: string }[] };
    const newest = messages[0];
    if (newest && newest.ID !== previous) {
      const messageResponse = await fetch(new URL(`/api/v1/message/${newest.ID}`, mailUrl));
      assert.equal(messageResponse.status, 200, "Mailpit message lookup failed");
      const { HTML } = await messageResponse.json() as { HTML: string };
      const href = HTML.match(/href="([^"]+\/auth\/v1\/verify\?[^"]+)"/i)?.[1];
      assert.ok(href, "Auth mail must contain its verification link");
      const link = new URL(href.replaceAll("&amp;", "&"));
      assert.equal(link.origin, supabaseUrl);
      assert.equal(link.searchParams.get("redirect_to"), `${appUrl}/auth/callback`);
      return { id: newest.ID, link };
    }
    await setTimeout(250);
  }
  throw new Error("The local mailbox did not receive the expected email");
}

async function sendLink(page: Page, email: string) {
  const form = page.getByRole("form", { name: "Sign in with an email link" });
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByRole("button", { name: "Send sign-in link" }).tap();
  const notice = form.getByRole("status").filter({ hasText: LINK_NOTICE });
  await notice.waitFor();
  return notice.textContent();
}

async function followLink(page: Page, link: URL, next: string) {
  const callback = "**/auth/callback?code=*";
  await page.route(callback, (route) => route.continue({ headers: { ...route.request().headers(), ...PROXY_HEADERS } }));
  const response = page.waitForResponse((res) => new URL(res.url()).pathname === "/auth/callback");
  await page.goto(link.href);
  assert.equal((await response).headers().location, next, "Callback must redirect with a browser-relative Location");
  await page.unroute(callback);
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, next);
}

async function signOut(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Sign out" }).tap();
  await page.waitForURL((url) => url.pathname === "/");
  await assertGuest(page);
}

async function enterPassword(page: Page, email: string, password: string) {
  const form = page.getByRole("form", { name: "Sign in with a password" });
  if (!await form.isVisible()) await page.getByText("Use a password", { exact: true }).tap();
  await form.getByLabel("Email", { exact: true }).fill(email);
  const currentPassword = form.getByLabel("Password", { exact: true });
  assert.equal(await currentPassword.getAttribute("autocomplete"), "current-password");
  await currentPassword.fill(password);
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  return form;
}

async function assertInvalidCredentials(supabaseUrl: string, key: string, email: string, password: string) {
  const response = await fetch(new URL("/auth/v1/token?grant_type=password", supabaseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: key, "X-Supabase-Api-Version": "2024-01-01" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 400);
  const body = await response.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["code", "message"], "A rejected grant must only contain the standard error");
  assert.deepEqual({ code: body.code, message: body.message }, INVALID_CREDENTIALS);
}

test("HERO-1: email links, existing-user transition, password opt-in and anonymous photo discovery", { timeout: 90_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const supabaseUrl = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const mailUrl = localUrl("MAILPIT_URL");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  assert.ok(serviceKey && publicKey, "Local Supabase test keys are required");
  const admin = createClient(supabaseUrl, serviceKey, AUTH_OPTIONS);
  const run = randomUUID();
  const email = `hero-1-${run}@beachhero.invalid`;
  const legacyEmail = `hero-1-legacy-${run}@beachhero.invalid`;
  const password = `Synthetic1-${randomUUID()}`;
  const legacyPassword = `Legacy1-${randomUUID()}`;
  const legacyReplacement = `Replacement1-${randomUUID()}`;
  const caption = `Synthetic HERO-1 photo ${run}`;
  const browser = await launchTestBrowser(t);
  t.after(async () => {
    try {
      await cleanUpPhotographer(admin, email);
    } finally {
      await cleanUpPhotographer(admin, legacyEmail);
    }
  });

  const bad = await fetch(`${appUrl}/auth/callback?error=access_denied&error_code=otp_expired&next=//elsewhere.invalid`, {
    redirect: "manual", headers: PROXY_HEADERS,
  });
  assert.equal(bad.status, 303);
  assert.equal(bad.headers.get("location"), "/login?next=%2Fupload&error=link");
  assert.equal(bad.headers.get("cache-control"), "no-store");
  const denied = await fetch(`${appUrl}/settings`, { redirect: "manual", headers: PROXY_HEADERS });
  assert.equal(denied.status, 307);
  assert.equal(new URL(denied.headers.get("location") ?? "/", appUrl).href, `${appUrl}/login?next=%2Fsettings`);

  const page = await newMobilePage(browser, VIEWPORT);
  const main = page.getByRole("main");
  const upload = main.getByRole("heading", { name: "Upload a photo or clip", exact: true });
  await page.goto(`${appUrl}${bad.headers.get("location")}`);
  await main.getByRole("alert").filter({ hasText: /expired or invalid/ }).waitFor();
  await page.goto(`${appUrl}/login?next=%2Fupload%3Ffrom%3Demail`);
  await assertGuest(page);
  assert.equal(await main.getByRole("form", { name: "Sign in with a password" }).isVisible(), false);
  await assertNoOverflow(page);
  const notice = await sendLink(page, email);
  const first = await readMailLink(mailUrl, supabaseUrl, appUrl, email);
  await followLink(page, first.link, "/upload?from=email");
  await upload.waitFor();
  assert.ok((await page.context().cookies()).some((cookie) => /^sb-.*-auth-token(?:\.\d+)?$/.test(cookie.name)));
  await page.reload();
  await upload.waitFor();

  await main.getByLabel("Photo or short clip", { exact: true }).setInputFiles(PHOTO);
  await main.getByRole("combobox", { name: "Beach", exact: true }).selectOption({ label: BEACH });
  await main.getByLabel("Date you shot it", { exact: true }).fill(DATE);
  await main.getByLabel("Caption (optional)", { exact: true }).fill(caption);
  await main.getByRole("button", { name: "Upload and publish", exact: true }).tap();
  const published = main.getByRole("status").filter({ hasText: /^Published\./ });
  await published.waitFor();
  const detail = await published.getByRole("link", { name: "View it", exact: true }).getAttribute("href");
  assert.match(detail ?? "", /^\/media\/[\da-f-]{36}$/);
  await signOut(page);

  // A used link cannot create a second session.
  await page.goto(first.link.href);
  await main.getByRole("alert").filter({ hasText: /expired or invalid/ }).waitFor();
  await assertGuest(page);
  await page.goto(`${appUrl}/settings`);
  assert.equal(await sendLink(page, email), notice);
  const second = await readMailLink(mailUrl, supabaseUrl, appUrl, email, first.id);
  await followLink(page, second.link, "/settings");

  const settings = main.getByRole("form", { name: "Set a password" });
  const newPassword = settings.getByLabel("New password", { exact: true });
  const confirm = settings.getByLabel("Confirm password", { exact: true });
  const enable = settings.getByRole("button", { name: "Enable password sign-in" });
  await newPassword.fill("onlyletters");
  await confirm.fill("onlyletters");
  await enable.tap();
  await settings.getByRole("alert").filter({ hasText: /Add a number/ }).waitFor();
  await assertNoOverflow(page);
  await newPassword.fill(password);
  await confirm.fill(password);
  await enable.tap();
  await main.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();
  await signOut(page);
  await page.goto(`${appUrl}/login`);
  await enterPassword(page, email, password);
  await upload.waitFor();
  await signOut(page);

  const old = await admin.auth.admin.createUser({
    email: legacyEmail, password: legacyPassword, email_confirm: true, user_metadata: { password_login_enabled: true },
  });
  assert.ifError(old.error);
  assert.ok(old.data.user);
  await assertInvalidCredentials(supabaseUrl, publicKey, legacyEmail, legacyPassword);
  await assertInvalidCredentials(supabaseUrl, publicKey, legacyEmail, `Wrong1-${run}`);
  await assertInvalidCredentials(supabaseUrl, publicKey, `missing-${run}@beachhero.invalid`, legacyPassword);
  await page.goto(`${appUrl}/login?next=%2Fsettings`);
  const failure = await enterPassword(page, legacyEmail, legacyPassword);
  const legacyError = failure.getByRole("alert").filter({ hasText: PASSWORD_REJECTED });
  await legacyError.waitFor();
  await assertGuest(page);
  await assertNoOverflow(page);
  assert.equal(await sendLink(page, legacyEmail), notice);
  const legacyMail = await readMailLink(mailUrl, supabaseUrl, appUrl, legacyEmail);
  await followLink(page, legacyMail.link, "/settings");
  await assertInvalidCredentials(supabaseUrl, publicKey, legacyEmail, legacyPassword);
  await page.reload();
  await enable.waitFor();
  await newPassword.fill(legacyReplacement);
  await confirm.fill(legacyReplacement);
  await enable.tap();
  await main.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();
  await signOut(page);
  await page.goto(`${appUrl}/login`);
  await enterPassword(page, legacyEmail, legacyReplacement);
  await upload.waitFor();
  await signOut(page);

  const guest = await newMobilePage(browser, VIEWPORT);
  await guest.goto(appUrl);
  await assertGuest(guest);
  await guest.getByRole("main").getByRole("link", { name: "Find footage", exact: true }).tap();
  const search = searchForm(guest);
  await search.beach.selectOption({ label: BEACH });
  await search.date.fill(DATE);
  await search.submit.tap();
  const gallery = guest.getByRole("list", { name: "Published media" });
  const card = gallery.getByRole("link", { name: `View footage: ${caption} (photo)`, exact: true });
  await card.waitFor();
  assert.equal(await card.count(), 1);
  assert.equal(await card.getAttribute("href"), detail);
  await card.tap();
  await assertGuest(guest);
  await assertDecodedFixturePhoto(guest.getByRole("main").getByRole("img", { name: caption, exact: true }));
});
