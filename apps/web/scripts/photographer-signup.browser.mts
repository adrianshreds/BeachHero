import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Locator, Page } from "playwright";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import {
  assertDecodedFixturePhoto,
  assertGuest,
  assertNoOverflow,
  launchTestBrowser,
  localUrl,
  newMobilePage,
  searchForm,
} from "./lib/browser-harness.mts";

const VIEWPORT = { width: 375, height: 844 };
const DATE = "2000-03-02";
const BEACH = "Pavones";
const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const PASSWORD_HINT = "Use at least 8 characters, including a letter (A–Z) and a number (0–9).";
const PASSWORD_ERROR = "Add a number (0–9) to your password.";

async function cleanUpPhotographer(admin: SupabaseClient, email: string) {
  // The account is created by the UI, so lookup also handles a failed run
  // where Auth created the account before the browser reached /upload.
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

function descriptions(field: Locator) {
  return field.evaluate((input) => (input.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => input.ownerDocument.getElementById(id)?.textContent));
}

async function assertInViewport(field: Locator) {
  const box = await field.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= VIEWPORT.width, "Each signup control and message must fit");
}

async function signOut(page: Page) {
  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: "Sign out", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/");
  await assertGuest(page);
}

test("HERO-1: mobile signup recovers from a password error and the photographer can publish", { timeout: 60_000 }, async (t) => {
  const appUrl = localUrl("APP_URL");
  const supabaseUrl = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(serviceKey, "A local Supabase service-role key is required for synthetic account cleanup");
  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const run = randomUUID();
  const email = `hero-1-${run}@beachhero.invalid`;
  const password = `Synthetic1-${randomUUID()}`;
  const caption = `Synthetic HERO-1 photo ${run}`;
  const browser = await launchTestBrowser(t);
  t.after(async () => {
    try {
      await cleanUpPhotographer(admin, email);
    } catch (cause) {
      throw new Error(`Cleanup failed for the synthetic photographer ${email}`, { cause });
    }
  });
  const page = await newMobilePage(browser, VIEWPORT);
  const main = page.getByRole("main");
  const uploadHeading = main.getByRole("heading", { name: "Upload a photo or clip", exact: true });
  const signUp = main.getByRole("form", { name: "New photographer? Create an account", exact: true });
  const signupEmail = signUp.getByLabel("Email", { exact: true });
  const signupPassword = signUp.getByLabel("Password", { exact: true });
  const create = signUp.getByRole("button", { name: "Create account", exact: true });

  await page.goto(`${appUrl}/login`);
  await assertGuest(page);
  await signUp.getByText(PASSWORD_HINT, { exact: true }).waitFor();
  assert.deepEqual(await descriptions(signupPassword), [PASSWORD_HINT]);
  assert.equal(await signupPassword.getAttribute("autocomplete"), "new-password");
  await assertNoOverflow(page);

  await signupEmail.fill(email);
  await signupPassword.fill("onlyletters");
  await create.tap();
  const alert = signUp.getByRole("alert");
  await alert.waitFor();
  assert.equal(await alert.textContent(), PASSWORD_ERROR);
  assert.equal(await signupPassword.getAttribute("aria-invalid"), "true");
  assert.deepEqual(await descriptions(signupPassword), [PASSWORD_HINT, PASSWORD_ERROR]);
  assert.equal(await signupEmail.inputValue(), email, "Keep the email when a password needs correction");
  assert.equal(new URL(page.url()).pathname, "/login");
  await assertGuest(page);
  await assertNoOverflow(page);
  for (const field of [signupEmail, signupPassword, alert, create]) await assertInViewport(field);

  await signupPassword.fill(password);
  await create.tap();
  await page.waitForURL((url) => url.pathname === "/upload");
  await uploadHeading.waitFor();
  await signOut(page);

  await page.getByRole("link", { name: "Photographer sign in", exact: true }).tap();
  const signIn = main.getByRole("form", { name: "Sign in", exact: true });
  const currentPassword = signIn.getByLabel("Password", { exact: true });
  assert.equal(await currentPassword.getAttribute("autocomplete"), "current-password");
  await signIn.getByLabel("Email", { exact: true }).fill(email);
  await currentPassword.fill(password);
  await signIn.getByRole("button", { name: "Sign in", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/upload");
  await uploadHeading.waitFor();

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

  const guest = await newMobilePage(browser, VIEWPORT);
  await guest.goto(`${appUrl}/`);
  await assertGuest(guest);
  const search = searchForm(guest);
  await search.beach.selectOption({ label: BEACH });
  await search.date.fill(DATE);
  await search.submit.tap();
  const gallery = guest.getByRole("list", { name: "Published media" });
  const card = gallery.getByRole("link", { name: `Open photo: ${caption}`, exact: true });
  await card.waitFor();
  assert.equal(await card.count(), 1, "The gallery must show exactly one matching publication");
  assert.equal(await card.getAttribute("href"), detail);
  await card.tap();
  await guest.getByRole("heading", { name: caption, exact: true }).waitFor();
  await assertGuest(guest);
  await assertDecodedFixturePhoto(guest.getByRole("main").getByRole("img", { name: caption, exact: true }));
});
