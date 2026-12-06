import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import type { Page } from "playwright";
import sharp from "sharp";
import { pinnedFetch } from "../src/lib/loopback-policy.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { mailLink, redeem, requestLink } from "./lib/browser-email-auth.mts";
import { assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { fixtureMailboxes } from "./lib/fixture-mailboxes.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";
import { ownerReadFault } from "./lib/owner-read-fault.mts";

const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));

async function choose(page: Page, locale: "es-CR" | "en") {
  const label = locale === "es-CR" ? "Español" : "English";
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.waitForFunction((language) => document.documentElement.lang === language, locale);
  await page.getByRole("button", { name: label, pressed: true, exact: true }).waitFor();
}

test("HERO-8: account settings and capture credits lead to a bilingual public profile", { timeout: 100_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const inbox = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(key);
  const admin = createClient(api, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(api) },
  });
  const sql = createFixtureSql(process.env.SUPABASE_DB_URL ?? "");
  const accountFor = (email: string) => sql(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
  const mailboxes = fixtureMailboxes(accountFor, (id) => deleteAccountAndMedia(admin, id));
  t.after(() => mailboxes.cleanUp());
  const email = mailboxes.next("hero8-browser");
  const browser = await launchTestBrowser(t);
  const owner = await newMobilePage(browser, { width: 375, height: 844 });
  const guest = await newMobilePage(browser, { width: 390, height: 844 });
  const other = await newMobilePage(browser, { width: 390, height: 844 });

  async function signIn(page: Page, mailbox: string, next: string) {
    await page.goto(app + "/login?next=" + encodeURIComponent(next));
    await requestLink(page, mailbox);
    const message = await mailLink(inbox, app, mailbox);
    await redeem(page, message.link, next);
    return message.id;
  }

  const firstMail = await signIn(owner, email, "/settings");
  await owner.getByRole("heading", { name: "Public profile" }).waitFor();
  await owner.getByText("Your username, profile photo, bio and Instagram handle are public.", { exact: false }).waitFor();
  await owner.getByRole("heading", { name: "Password sign-in" }).waitFor();
  assert.equal(await owner.locator("[name=username]").inputValue(), "");
  assert.equal(await owner.getByRole("link", { name: "View public profile" }).count(), 0);
  const accountId = accountFor(email);
  assert.ok(accountId);

  // A legacy account can still publish before choosing to have a profile.
  await owner.goto(app + "/upload");
  await owner.locator("input[type=file]").setInputFiles(PHOTO);
  await owner.locator("select[name=beach]").selectOption("pavones");
  await owner.locator("input[name=date]").fill("2026-11-20");
  await owner.locator("textarea[name=caption]").fill("HERO-8 synthetic published photo");
  await owner.getByRole("button", { name: "Upload and publish" }).click();
  const item = owner.getByRole("link", { name: "View it" });
  await item.waitFor();
  const detail = (await item.getAttribute("href"))!;
  assert.match(detail, /^\/media\//);
  await guest.goto(app + detail);
  await guest.getByRole("heading", { name: "HERO-8 synthetic published photo" }).waitFor();
  assert.equal(await guest.getByRole("link", { name: /Published by/ }).count(), 0);

  await owner.goto(app + "/settings");
  const username = `surf${randomUUID().replaceAll("-", "").slice(0, 26)}`;
  const bio = "<b>Plain text</b>\n" + "w".repeat(258);
  assert.equal(bio.length, 276);
  await owner.locator("[name=username]").fill(username.toUpperCase());
  const bioInput = owner.locator("[name=bio]");
  const tooLong = "🏄".repeat(281);
  await bioInput.fill(tooLong);
  await owner.getByText("281 of 280 characters").waitFor();
  assert.equal(await bioInput.inputValue(), tooLong);
  assert.equal(await bioInput.getAttribute("aria-invalid"), "true");
  await owner.getByRole("button", { name: "Save profile", exact: true }).click();
  await owner.getByRole("alert").filter({ hasText: "Enter a plain-text bio of 280 characters or fewer." }).waitFor();
  await bioInput.fill("🏄".repeat(280));
  await owner.getByText("280 of 280 characters").waitFor();
  assert.equal(await bioInput.getAttribute("aria-invalid"), null);
  await bioInput.fill(bio);
  await choose(owner, "es-CR");
  assert.equal(await owner.locator("[name=username]").inputValue(), username.toUpperCase());
  assert.equal(await owner.locator("[name=bio]").inputValue(), bio);
  await owner.getByRole("button", { name: "Guardar perfil", exact: true }).press("Enter");
  await owner.getByRole("status").filter({ hasText: "Se guardó el perfil." }).waitFor();
  assert.equal(await owner.locator("[name=username]").inputValue(), username);
  await owner.getByRole("link", { name: "Ver perfil público" }).waitFor();
  await assertNoOverflow(owner);

  // The setter retains the selected file and dirty text across a language switch.
  const file = owner.locator("input[name=avatar]");
  await file.setInputFiles(PHOTO);
  await owner.locator("[name=bio]").fill(bio + "!");
  await choose(owner, "en");
  assert.equal(await file.evaluate((input: HTMLInputElement) => input.files?.[0]?.name), "synthetic-photo.jpg");
  assert.equal(await owner.locator("[name=bio]").inputValue(), bio + "!");
  await owner.getByRole("button", { name: "Upload photo", exact: true }).press("Enter");
  await owner.getByRole("status").filter({ hasText: "Profile photo saved." }).waitFor();
  await owner.reload();
  assert.equal(await owner.locator("[name=bio]").inputValue(), bio);
  const avatar = owner.locator(".profile-photo-editor .profile-avatar img:not(.profile-avatar-placeholder)");
  await avatar.waitFor();
  const currentPhoto = await avatar.getAttribute("src");

  await guest.goto(app + detail);
  const profilePayload = guest.waitForResponse((response) =>
    new URL(response.url()).pathname === `/u/${username}` &&
    Boolean(response.headers()["content-type"]?.includes("text/x-component")));
  const credit = guest.getByRole("link", { name: `Published by @${username}` });
  const originalCredit = (await credit.getAttribute("href"))!;
  assert.equal(originalCredit, `/u/${username}?capture=${detail.split("/").at(-1)}`);
  await credit.click();
  const wire = await (await profilePayload).text();
  assert.ok(wire.includes(username) && !wire.includes(accountId) && !wire.includes(email),
    "The React Server Component response included private identity data");
  await guest.waitForURL(app + originalCredit);
  await guest.getByRole("heading", { name: `@${username}` }).waitFor();
  assert.equal(await guest.locator(".profile-bio").textContent(), bio);
  assert.equal(await guest.locator(".profile-bio b").count(), 0);
  await assertNoOverflow(guest);
  assert.equal(await guest.locator(".public-profile .profile-avatar img").getAttribute("alt"), "");
  const avatarRequest = "**/api/profile/avatar/**";
  let failedImageRequests = 0;
  await guest.route(avatarRequest, (route) => {
    failedImageRequests++;
    return route.fulfill({ status: 503 });
  });
  await guest.reload();
  await guest.locator(".public-profile .profile-avatar img.profile-avatar-placeholder").waitFor();
  assert.equal(failedImageRequests, 1);
  await guest.unroute(avatarRequest);
  await choose(guest, "es-CR");
  await guest.getByRole("heading", { name: "Capturas publicadas" }).waitFor();
  await assertNoOverflow(guest);
  await guest.getByRole("link", { name: /HERO-8 synthetic published photo/ }).click();
  await guest.getByRole("link", { name: `Publicado por @${username}` }).waitFor();
  await guest.goto(app + `/u/${username.toUpperCase()}`);
  assert.equal(guest.url(), app + `/u/${username}`);

  await signIn(other, mailboxes.next("hero8-other"), "/settings");
  await other.locator("[name=username]").fill(username.toUpperCase());
  await other.locator("[name=bio]").fill("This stays after a failed save.");
  await other.getByRole("button", { name: "Save profile", exact: true }).click();
  await other.getByRole("alert").filter({ hasText: "That username is taken." }).waitFor();
  assert.equal(await other.locator("[name=username]").inputValue(), username.toUpperCase());
  assert.equal(await other.locator("[name=username]").getAttribute("aria-invalid"), "true");
  assert.equal(await other.locator("[name=bio]").inputValue(), "This stays after a failed save.");

  await owner.locator(".profile-visibility dialog").waitFor({ state: "hidden" });
  const hide = owner.getByRole("button", { name: "Hide public profile", exact: true });
  await hide.press("Enter");
  let dialog = owner.getByRole("dialog", { name: "Hide public profile" });
  await dialog.getByText("Your account and published captures will stay as they are.", { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await owner.waitForFunction(() => document.activeElement?.textContent === "Hide public profile");
  assert.equal((await guest.request.get(app + originalCredit)).status(), 200);
  await hide.press("Enter");
  await dialog.getByRole("button", { name: "Hide public profile", exact: true }).press("Enter");
  await owner.getByRole("status").filter({ hasText: "Your profile is hidden." }).waitFor();
  assert.equal(await owner.getByRole("link", { name: "View public profile" }).count(), 0);
  assert.equal((await guest.request.get(app + `/u/${username}`)).status(), 404);
  assert.equal((await guest.request.get(app + originalCredit)).status(), 404);
  assert.equal((await guest.request.get(app + currentPhoto)).status(), 404);
  await guest.goto(app + detail);
  await guest.getByRole("heading", { name: "HERO-8 synthetic published photo" }).waitFor();
  assert.equal(await guest.getByRole("link", { name: /Publicado por/ }).count(), 0);
  await owner.reload();
  assert.equal(await owner.locator("[name=username]").inputValue(), username);
  assert.equal(await bioInput.inputValue(), bio);
  await bioInput.fill(bio + "!");
  await owner.getByRole("button", { name: "Save profile", exact: true }).click();
  await owner.getByRole("status").filter({ hasText: "Profile saved." }).waitFor();
  assert.equal((await guest.request.get(app + originalCredit)).status(), 404, "Saving edits does not restore visibility");
  await choose(owner, "es-CR");
  await owner.getByRole("button", { name: "Hacer público el perfil", exact: true }).press("Enter");
  dialog = owner.getByRole("dialog", { name: "Hacer público el perfil" });
  await dialog.getByText("Las personas verán su foto y biografía", { exact: false }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Cancelar" }).evaluate((button) => button === document.activeElement), true);
  await assertNoOverflow(owner);
  await dialog.getByRole("button", { name: "Hacer público el perfil", exact: true }).press("Enter");
  await owner.getByRole("status").filter({ hasText: "Su perfil vuelve a ser público." }).waitFor();
  assert.equal((await guest.request.get(app + currentPhoto)).status(), 200);
  assert.equal((await guest.request.get(app + originalCredit)).status(), 200);
  await guest.reload();
  await guest.getByRole("link", { name: `Publicado por @${username}` }).waitFor();

  // A genuine high-resolution image gets an actionable error in either language.
  const oversized = await sharp({ create: { width: 9000, height: 7200, channels: 3, background: "navy" } }).jpeg().toBuffer();
  await file.setInputFiles({ name: "too-many-pixels.jpg", mimeType: "image/jpeg", buffer: oversized });
  await owner.getByRole("button", { name: "Reemplazar foto", exact: true }).click();
  await owner.getByRole("alert").filter({ hasText: "Elija una foto de hasta 64 megapíxeles" }).waitFor();
  await choose(owner, "en");
  await owner.getByRole("alert").filter({ hasText: "Choose a photo with 64 megapixels or fewer" }).waitFor();

  // Invalid replacement leaves the existing avatar and the failed selection intact.
  await file.setInputFiles({ name: "unreadable.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not an image") });
  await owner.getByRole("button", { name: "Replace photo", exact: true }).click();
  await owner.getByRole("alert").filter({ hasText: "Could not read this image." }).waitFor();
  assert.equal(await file.evaluate((input: HTMLInputElement) => input.files?.[0]?.name), "unreadable.jpg");
  assert.equal(await avatar.getAttribute("src"), currentPhoto);
  await choose(owner, "es-CR");
  await owner.getByRole("alert").filter({ hasText: "No se pudo leer la imagen." }).waitFor();
  await owner.getByRole("button", { name: "Quitar foto", exact: true }).press("Enter");
  await owner.getByRole("status").filter({ hasText: "Se quitó la foto de perfil." }).waitFor();
  await owner.waitForFunction(() => document.activeElement?.getAttribute("name") === "avatar");

  await owner.locator("[name=username]").fill("admin");
  await owner.getByRole("button", { name: "Guardar perfil", exact: true }).click();
  await owner.getByRole("alert").filter({ hasText: "Ese nombre de usuario está reservado." }).waitFor();
  const renamed = "wave_" + username.slice(5);
  await owner.locator("[name=username]").fill(renamed);
  await owner.locator("[name=bio]").fill(" ");
  await owner.getByRole("button", { name: "Guardar perfil", exact: true }).click();
  await owner.getByRole("status").filter({ hasText: "Se guardó el perfil." }).waitFor();
  assert.equal((await guest.goto(app + `/u/${username}`))?.status(), 404);
  await guest.getByRole("heading", { name: "Perfil no disponible" }).waitFor();

  await other.locator("[name=username]").fill(username);
  await other.getByRole("button", { name: "Save profile", exact: true }).click();
  await other.getByRole("status").filter({ hasText: "Profile saved." }).waitFor();
  await guest.goto(app + `/u/${username}`);
  await guest.getByText("Aún no hay capturas publicadas.", { exact: true }).waitFor();
  assert.equal((await guest.request.get(app + originalCredit)).status(), 404,
    "A stale credit does not open the new holder's profile");
  await guest.goto(app + detail);
  await guest.getByRole("link", { name: `Publicado por @${renamed}` }).waitFor();

  await owner.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await owner.waitForURL(app + "/");
  await choose(owner, "en");
  await owner.goto(app + "/settings");
  await requestLink(owner, email);
  await redeem(owner, (await mailLink(inbox, app, email, firstMail)).link, "/settings");
  assert.equal(await owner.locator("[name=username]").inputValue(), renamed);
  assert.equal(await owner.locator("[name=bio]").inputValue(), "");
  assert.equal(await owner.locator(".profile-avatar img.profile-avatar-placeholder").count(), 1);
  const expiredHandle = `expired_${randomUUID().slice(0, 8)}`;
  await owner.locator("[name=username]").fill(expiredHandle);
  await owner.context().clearCookies();
  await owner.getByRole("button", { name: "Save profile", exact: true }).click();
  await owner.waitForURL((next) => next.pathname === "/login" && next.searchParams.get("next") === "/settings");
  assert.equal((await guest.request.get(app + `/u/${expiredHandle}`)).status(), 404);
});

test("HERO-8 follow-up: Instagram handle, naming rules and the redesigned profile in both languages", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const inbox = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(key);
  const admin = createClient(api, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(api) },
  });
  const sql = createFixtureSql(process.env.SUPABASE_DB_URL ?? "");
  const accountFor = (email: string) => sql(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
  const mailboxes = fixtureMailboxes(accountFor, (id) => deleteAccountAndMedia(admin, id));
  t.after(() => mailboxes.cleanUp());
  const email = mailboxes.next("hero8-instagram");
  const browser = await launchTestBrowser(t);
  const phone = await newMobilePage(browser, { width: 375, height: 844 });
  const guest = await newMobilePage(browser, { width: 390, height: 844 });
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: "en-US", hasTouch: true });
  desktop.setDefaultTimeout(8_000);

  // Nothing on any page may call Instagram.
  const outbound: string[] = [];
  for (const page of [phone, guest, desktop]) {
    page.on("request", (request) => { if (/instagram\.com/.test(new URL(request.url()).hostname)) outbound.push(request.url()); });
    await page.route(/^https?:\/\/([^/]*\.)?instagram\.com\//, (route) => route.abort());
  }

  await phone.goto(app + "/login?next=" + encodeURIComponent("/settings"));
  await requestLink(phone, email);
  const phoneMail = await mailLink(inbox, app, email);
  await redeem(phone, phoneMail.link, "/settings");
  const accountId = accountFor(email);
  assert.ok(accountId);
  // An account whose username predates the naming rules, written straight into the table.
  const legacy = `fuck_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  sql("update public.profiles set username = :'name', bio = 'Before the rules' where id = :'id';", { id: accountId, name: legacy });
  await phone.reload();
  assert.equal(await phone.locator("[name=username]").inputValue(), legacy);
  assert.equal(await phone.locator("[name=instagram]").inputValue(), "");

  // Layout: the profile settings are one column on a phone and two on a desktop, without overflow.
  await assertNoOverflow(phone);
  const columns = (page: Page) => page.locator(".profile-settings").evaluate((grid) =>
    getComputedStyle(grid).gridTemplateColumns.split(" ").length);
  assert.equal(await columns(phone), 1);
  await phone.getByRole("heading", { name: "Public profile", level: 2 }).waitFor();
  await phone.getByRole("heading", { name: "Profile photo", level: 2 }).waitFor();
  await phone.getByRole("heading", { name: "Profile visibility", level: 2 }).waitFor();

  // Keyboard: Tab reaches username, bio, Instagram and Save, in that order, and Enter in the handle field submits.
  await phone.locator("[name=username]").focus();
  const focusOrder: string[] = [];
  for (let step = 0; step < 4; step++) {
    focusOrder.push(await phone.evaluate(() => document.activeElement?.getAttribute("name") ?? document.activeElement?.textContent ?? ""));
    await phone.keyboard.press("Tab");
  }
  assert.deepEqual(focusOrder, ["username", "bio", "instagram", "Save profile"]);

  // A legacy name saves unchanged with a handle. Handle errors sit by the field, in both languages, and keep input.
  await phone.locator("[name=instagram]").fill("https://instagram.com/surf");
  await phone.getByRole("button", { name: "Save profile", exact: true }).click();
  const handleError = phone.getByRole("alert").filter({ hasText: "Enter a handle of up to 30 letters, numbers, periods or underscores. You may start with @." });
  await handleError.waitFor();
  const handleInput = phone.locator("[name=instagram]");
  assert.equal(await handleInput.inputValue(), "https://instagram.com/surf");
  assert.equal(await handleInput.getAttribute("aria-invalid"), "true");
  assert.match((await handleInput.getAttribute("aria-describedby")) ?? "", /profile-instagram-hint.*profile-feedback/);
  await phone.waitForFunction(() => document.activeElement?.getAttribute("name") === "instagram");
  await choose(phone, "es-CR");
  await phone.getByRole("alert").filter({ hasText: "Ingrese un usuario de hasta 30 letras, números, puntos o guiones bajos. Puede empezar con @." }).waitFor();
  assert.equal(await handleInput.inputValue(), "https://instagram.com/surf", "A language switch keeps the unsaved handle");
  await assertNoOverflow(phone);
  await handleInput.fill("  @Surf.CR ");
  await phone.keyboard.press("Enter");
  await phone.getByRole("status").filter({ hasText: "Se guardó el perfil." }).waitFor();
  assert.equal(await handleInput.inputValue(), "surf.cr");
  assert.equal(await phone.locator("[name=username]").inputValue(), legacy, "The legacy username saved as it was");

  // Public page: the link is built from the handle, safe, labelled in both languages, and nothing calls Instagram.
  const profile = app + `/u/${legacy}`;
  await guest.goto(profile);
  const social = guest.getByRole("link", { name: /Instagram · @surf\.cr/ });
  await social.waitFor();
  assert.equal(await social.getAttribute("href"), "https://www.instagram.com/surf.cr/");
  assert.equal(await social.getAttribute("target"), "_blank");
  assert.equal(await social.getAttribute("rel"), "noopener noreferrer nofollow ugc");
  assert.match((await social.textContent()) ?? "", /\(opens in a new tab\)/);
  await assertNoOverflow(guest);
  await choose(guest, "es-CR");
  await guest.getByRole("link", { name: /Instagram · @surf\.cr.*se abre en una pestaña nueva/ }).waitFor();
  assert.deepEqual(outbound, [], "The profile made no request to Instagram");
  assert.equal(await guest.getByRole("link", { name: "Editar perfil" }).count(), 0, "Guests get no edit link");
  assert.equal((await guest.locator(".public-profile h1").textContent()), `@${legacy}`);

  // The owner sees the way back to settings on their own public page.
  await phone.goto(profile);
  await phone.getByRole("link", { name: "Editar perfil" }).waitFor();

  // New names are checked on the server: generic field error, input kept, and the saved profile unchanged.
  await phone.goto(app + "/settings");
  await phone.locator("[name=username]").fill("f_u_c_k_you");
  await phone.locator("[name=bio]").fill("Typed bio is kept");
  await phone.getByRole("button", { name: "Guardar perfil", exact: true }).click();
  await phone.getByRole("alert").filter({ hasText: "Ese nombre de usuario no se puede usar. Pruebe con otro." }).waitFor();
  assert.equal(await phone.locator("[name=username]").inputValue(), "f_u_c_k_you");
  assert.equal(await phone.locator("[name=bio]").inputValue(), "Typed bio is kept");
  assert.equal(await phone.locator("[name=username]").getAttribute("aria-invalid"), "true");
  await phone.waitForFunction(() => document.activeElement?.getAttribute("name") === "username");
  await choose(phone, "en");
  await phone.getByRole("alert").filter({ hasText: "That username can’t be used. Try a different one." }).waitFor();
  await phone.locator("[name=username]").fill("b34chh3r0");
  await phone.getByRole("button", { name: "Save profile", exact: true }).click();
  await phone.getByRole("alert").filter({ hasText: "That username is reserved. Choose another." }).waitFor();
  const fresh = "pura_" + randomUUID().replaceAll("-", "").slice(0, 10);
  await phone.locator("[name=username]").fill(fresh);
  await phone.getByRole("button", { name: "Save profile", exact: true }).click();
  await phone.getByRole("status").filter({ hasText: "Profile saved." }).waitFor();
  assert.equal(await phone.locator("[name=instagram]").inputValue(), "surf.cr", "A rename keeps the handle");
  assert.equal((await guest.request.get(profile)).status(), 404, "The old username no longer points here");
  assert.ok((await (await guest.request.get(app + `/u/${fresh}`)).text()).includes("https://www.instagram.com/surf.cr/"));

  // Longest values do not overflow a phone, in either language, or the desktop layout.
  const longName = "x".repeat(30);
  await phone.locator("[name=username]").fill(longName);
  await phone.locator("[name=bio]").fill("w".repeat(280));
  await phone.locator("[name=instagram]").fill("a".repeat(15) + "." + "b".repeat(14));
  await phone.getByRole("button", { name: "Save profile", exact: true }).click();
  await phone.getByRole("status").filter({ hasText: "Profile saved." }).waitFor();
  await assertNoOverflow(phone);
  await guest.goto(app + `/u/${longName}`);
  await assertNoOverflow(guest);
  await choose(guest, "en");
  await assertNoOverflow(guest);
  await guest.getByRole("link", { name: /Instagram · @a{15}\.b{14}/ }).waitFor();
  await desktop.goto(app + "/login?next=" + encodeURIComponent("/settings"));
  await requestLink(desktop, email);
  await redeem(desktop, (await mailLink(inbox, app, email, phoneMail.id)).link, "/settings");
  await desktop.getByRole("heading", { name: "Public profile", level: 2 }).waitFor();
  assert.equal(await columns(desktop), 2);
  await assertNoOverflow(desktop);
  await desktop.goto(app + `/u/${longName}`);
  await assertNoOverflow(desktop);

  // Removing the handle removes the link; hiding the profile removes the page.
  await phone.getByRole("button", { name: "Remove Instagram handle", exact: true }).click();
  await phone.getByRole("status").filter({ hasText: "Instagram handle removed." }).waitFor();
  assert.equal(await phone.locator("[name=instagram]").inputValue(), "");
  await phone.waitForFunction(() => document.activeElement?.getAttribute("name") === "instagram");
  assert.equal(await phone.getByRole("button", { name: "Remove Instagram handle" }).count(), 0);
  await guest.reload();
  assert.equal(await guest.getByRole("link", { name: /Instagram/ }).count(), 0);
  await phone.locator("[name=instagram]").fill("again_here");
  await phone.getByRole("button", { name: "Save profile", exact: true }).click();
  await phone.getByRole("status").filter({ hasText: "Profile saved." }).waitFor();
  await guest.reload();
  await guest.getByRole("link", { name: /Instagram · @again_here/ }).waitFor();
  await phone.getByRole("button", { name: "Hide public profile", exact: true }).click();
  await phone.getByRole("dialog").getByRole("button", { name: "Hide public profile", exact: true }).click();
  await phone.getByRole("status").filter({ hasText: "Your profile is hidden." }).waitFor();
  assert.equal((await guest.goto(app + `/u/${longName}`))?.status(), 404);
  assert.equal(await phone.locator("[name=instagram]").inputValue(), "again_here", "Hidden profiles keep their saved handle");
  assert.deepEqual(outbound, [], "No page requested Instagram");
});

test("HERO-8 follow-up: two open tabs cannot republish a removed handle or rewrite the other's details", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const inbox = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(key);
  const admin = createClient(api, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(api) },
  });
  const sql = createFixtureSql(process.env.SUPABASE_DB_URL ?? "");
  const accountFor = (email: string) => sql(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
  const mailboxes = fixtureMailboxes(accountFor, (id) => deleteAccountAndMedia(admin, id));
  t.after(() => mailboxes.cleanUp());
  const email = mailboxes.next("hero8-tabs");
  const browser = await launchTestBrowser(t);
  // One browser profile, one session, two tabs.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US", isMobile: true, hasTouch: true });
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  tabA.setDefaultTimeout(8_000);
  tabB.setDefaultTimeout(8_000);
  const guest = await newMobilePage(browser, { width: 390, height: 844 });
  const input = (page: Page, name: string) => page.locator(`[name=${name}]`);
  const save = async (page: Page, expected: string) => {
    await page.getByRole("button", { name: "Save profile", exact: true }).click();
    await page.getByRole("status").filter({ hasText: expected }).waitFor();
  };
  const refreshed = "Saved. Your profile had changed in another tab, so the form now shows the latest.";
  const handleLink = (page: Page) => page.getByRole("link", { name: /Instagram ·/ });

  await tabA.goto(app + "/login?next=" + encodeURIComponent("/settings"));
  await requestLink(tabA, email);
  await redeem(tabA, (await mailLink(inbox, app, email)).link, "/settings");
  const name = `two_tabs_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  await input(tabA, "username").fill(name);
  await input(tabA, "bio").fill("First bio");
  await input(tabA, "instagram").fill("@tab.one");
  await save(tabA, "Profile saved.");
  await tabB.goto(app + "/settings");
  assert.equal(await input(tabB, "instagram").inputValue(), "tab.one");
  await guest.goto(`${app}/u/${name}`);
  await handleLink(guest).waitFor();

  // 1. Tab B removes the handle. Tab A still shows it, and saves a new bio.
  await tabB.getByRole("button", { name: "Remove Instagram handle", exact: true }).click();
  await tabB.getByRole("status").filter({ hasText: "Instagram handle removed." }).waitFor();
  assert.equal(await input(tabA, "instagram").inputValue(), "tab.one", "Tab A is out of date");
  await input(tabA, "bio").fill("Bio from the out-of-date tab");
  await save(tabA, refreshed);
  assert.equal(await input(tabA, "instagram").inputValue(), "", "The form shows the handle is gone");
  assert.equal(await input(tabA, "bio").inputValue(), "Bio from the out-of-date tab");
  await tabA.reload();
  assert.equal(await input(tabA, "instagram").inputValue(), "");
  assert.equal(await input(tabA, "bio").inputValue(), "Bio from the out-of-date tab");
  await guest.reload();
  await guest.getByText("Bio from the out-of-date tab").waitFor();
  assert.equal(await handleLink(guest).count(), 0, "Guests must not see a handle that was removed");

  // 2. Tab A adds a handle and a newer bio. Tab B, out of date, removes the handle:
  //    only the handle changes, and the draft typed in tab B stays unsaved.
  await input(tabA, "instagram").fill("again.one");
  await input(tabA, "bio").fill("Newer bio");
  await save(tabA, "Profile saved.");
  await tabB.reload();
  assert.equal(await input(tabB, "instagram").inputValue(), "again.one");
  assert.equal(await input(tabB, "bio").inputValue(), "Newer bio");
  await input(tabA, "bio").fill("Newest bio");
  await save(tabA, "Profile saved.");
  await input(tabB, "bio").fill("A draft that was never saved");
  await tabB.getByRole("button", { name: "Remove Instagram handle", exact: true }).click();
  await tabB.getByRole("status").filter({ hasText: "Instagram handle removed." }).waitFor();
  assert.equal(await input(tabB, "instagram").inputValue(), "");
  assert.equal(await input(tabB, "bio").inputValue(), "A draft that was never saved", "Removing the handle keeps the draft");
  await tabA.reload();
  assert.equal(await input(tabA, "bio").inputValue(), "Newest bio", "Removing the handle did not save the other tab's draft or bio");
  assert.equal(await input(tabA, "username").inputValue(), name);
  await guest.reload();
  await guest.getByText("Newest bio").waitFor();
  assert.equal(await handleLink(guest).count(), 0);

  // 3. Tab A renames the profile. Tab B, out of date, saves only a bio: the new name stays.
  const renamed = `${name}_b`;
  await input(tabA, "username").fill(renamed);
  await save(tabA, "Profile saved.");
  await input(tabB, "bio").fill("Bio saved after the rename");
  assert.equal(await input(tabB, "username").inputValue(), name, "Tab B is out of date");
  await save(tabB, refreshed);
  assert.equal(await input(tabB, "username").inputValue(), renamed);
  await tabA.reload();
  assert.equal(await input(tabA, "username").inputValue(), renamed);
  assert.equal(await input(tabA, "bio").inputValue(), "Bio saved after the rename");
  assert.equal((await guest.goto(`${app}/u/${name}`))?.status(), 404, "The old name was not restored");
  await guest.goto(`${app}/u/${renamed}`);
  await guest.getByText("Bio saved after the rename").waitFor();
  assert.equal(await handleLink(guest).count(), 0);

  // 4. Both tabs save different details at once; both land.
  await tabB.reload();
  await input(tabA, "instagram").fill("both.tabs");
  await input(tabB, "bio").fill("Bio from tab B");
  await Promise.all([
    tabA.getByRole("button", { name: "Save profile", exact: true }).click(),
    tabB.getByRole("button", { name: "Save profile", exact: true }).click(),
  ]);
  await tabA.getByRole("status").first().waitFor();
  await tabB.getByRole("status").first().waitFor();
  await guest.reload();
  await guest.getByText("Bio from tab B").waitFor();
  await handleLink(guest).waitFor();
  assert.equal(await handleLink(guest).getAttribute("href"), "https://www.instagram.com/both.tabs/");
});

test("HERO-8 follow-up: a save with nothing to save and a save that cannot be read back are reported honestly", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const inbox = localUrl("MAILPIT_URL");
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(key);
  const admin = createClient(api, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(api) },
  });
  const sql = createFixtureSql(process.env.SUPABASE_DB_URL ?? "");
  const accountFor = (email: string) => sql(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
  const mailboxes = fixtureMailboxes(accountFor, (id) => deleteAccountAndMedia(admin, id));
  t.after(() => mailboxes.cleanUp());
  const email = mailboxes.next("hero8-honest");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, { width: 390, height: 844 });
  const saves: string[] = [];
  page.on("request", (request) => { if (request.method() === "PATCH" && request.url().endsWith("/api/profile")) saves.push(request.postData() ?? ""); });
  await page.goto(app + "/login?next=" + encodeURIComponent("/settings"));
  await requestLink(page, email);
  await redeem(page, (await mailLink(inbox, app, email)).link, "/settings");
  const name = `honest_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const field = (n: string) => page.locator(`[name=${n}]`);
  await field("username").fill(name);
  await field("bio").fill("Saved bio");
  await field("instagram").fill("@keep.me");
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Profile saved." }).waitFor();
  assert.equal(saves.length, 1);

  // Nothing edited: nothing is sent and the page does not claim a save.
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "No changes to save." }).waitFor();
  assert.equal(await page.getByText("Profile saved.").count(), 0, "A save with no edits must not be confirmed");
  assert.equal(saves.length, 1, "A save with no edits sent a request");
  await choose(page, "es-CR");
  await page.getByRole("status").filter({ hasText: "No hay cambios que guardar." }).waitFor();
  await choose(page, "en");

  // The write goes through but the saved profile cannot be read back (checked in both languages;
  // the language is chosen first because the settings page itself cannot load for this account
  // while its read is failing). The fault belongs to this one synthetic account and changes no grant.
  const accountId = accountFor(email);
  assert.ok(accountId);
  const fault = ownerReadFault(sql, accountId);
  t.after(() => fault.clear());
  const baseline = fault.snapshot();
  const rounds = [
    { locale: "en", save: "Save profile", bio: "Bio saved without a readback", handle: "@still.typing", typed: "still.typing",
      message: "Saved. We couldn’t reload your profile to confirm it, so refresh the page to check.", remove: "Remove Instagram handle" },
    { locale: "es-CR", save: "Guardar perfil", bio: "Biografía guardada sin lectura", handle: "@sigue.aqui", typed: "sigue.aqui",
      message: "Se guardó. No pudimos volver a cargar su perfil para confirmarlo; actualice la página para verificar.", remove: "Quitar usuario de Instagram" },
  ] as const;
  for (const round of rounds) {
    await choose(page, round.locale);
    fault.arm();
    await field("bio").fill(round.bio);
    await field("instagram").fill(round.handle);
    await page.getByRole("button", { name: round.save, exact: true }).click();
    await page.getByRole("status").filter({ hasText: round.message }).waitFor();
    assert.deepEqual(JSON.parse(saves.at(-1) ?? "{}"), { bio: round.bio, instagram: round.typed });
    assert.equal(await field("username").inputValue(), name, "The username is not shown as removed");
    assert.equal(await field("bio").inputValue(), round.bio);
    assert.equal(await field("instagram").inputValue(), round.typed, "What was typed stays in the form");
    await page.getByRole("button", { name: round.remove, exact: true }).waitFor();
    assert.ok(fault.faulted(), "The failed read is this account's own");
    // Reading works again: a refresh verifies what was saved.
    fault.clear();
    assert.equal(fault.snapshot(), baseline, "The fault changed no grant and no other account");
    await page.reload();
    assert.equal(await field("username").inputValue(), name);
    assert.equal(await field("bio").inputValue(), round.bio);
    assert.equal(await field("instagram").inputValue(), round.typed);
  }
});
