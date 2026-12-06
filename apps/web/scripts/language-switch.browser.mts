import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import type { Page, Route } from "playwright";
import { fixtureDatabaseUrl, pinnedFetch } from "../src/lib/loopback-policy.ts";
import { deleteAccountAndMedia } from "./lib/account-cleanup.mts";
import { mailLink, redeem, requestLink } from "./lib/browser-email-auth.mts";
import { assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { createFixtureSql } from "./lib/lifecycle-fixture-sql.mts";

const VIEWPORT = { width: 375, height: 844 };
const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const DATE = "2023-07-13";

const languageButton = (page: Page, language: "es-CR" | "en") =>
  page.getByRole("button", { name: language === "en" ? "English" : "Español", exact: true });

async function languageIs(page: Page, language: "es-CR" | "en") {
  const button = languageButton(page, language);
  await page.waitForFunction((lang) => {
    const visible = [...document.querySelectorAll(`button[lang="${lang}"][aria-pressed="true"]`)]
      .filter((element) => element.getBoundingClientRect().height >= 44);
    return document.documentElement.lang === lang && visible.length === 1;
  }, language);
  assert.equal(await button.getAttribute("lang"), language);
  assert.equal(await button.count(), 1, "Only the visible header exposes the switch");
}

async function choose(page: Page, language: "es-CR" | "en") {
  await languageButton(page, language).click();
  await languageIs(page, language);
}

test("HERO-7: first paint, keyboard, mobile routes, history and connection failures", { timeout: 75_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.route("https://maps.googleapis.com/**", (route) => route.abort());
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (/hydrat|did not match/i.test(message.text())) errors.push(message.text());
  });

  await page.context().addCookies([{ name: "bh-locale", value: "es", url: app }]);
  let response = await page.request.get(app);
  assert.match(await response.text(), /<html lang="en">/);
  await page.context().addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
  response = await page.request.get(app);
  const html = await response.text();
  assert.match(html, /<html lang="es-CR">/);
  assert.match(html, /<h1 id="landing-title"><span>Su sesión,<\/span> <span>desde la orilla\.<\/span><\/h1>/);
  assert.match(html, /Fotos y videos de surf por playa y fecha/);
  await page.goto(app);
  await languageIs(page, "es-CR");

  // Reach the controls from the document's tab order and switch in each direction.
  for (let tab = 0; tab < 8; tab++) {
    if (await languageButton(page, "en").evaluate((button) => button.matches(":focus"))) break;
    await page.keyboard.press("Tab");
  }
  assert.equal(await languageButton(page, "en").evaluate((button) => button.matches(":focus")), true);
  await page.keyboard.press("Space");
  await languageIs(page, "en");
  assert.equal(await languageButton(page, "en").evaluate((button) => button.matches(":focus-visible")), true);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await languageIs(page, "es-CR");
  assert.equal(await languageButton(page, "es-CR").evaluate((button) => button.matches(":focus")), true);

  for (const path of ["/", "/gallery", "/map", "/login?error=link", "/media/not-found"]) {
    for (const width of [320, 375, 390, 1440]) {
      await page.setViewportSize({ width, height: VIEWPORT.height });
      await page.goto(app + path);
      await languageIs(page, "es-CR");
      await assertNoOverflow(page);
      await choose(page, "en");
      await assertNoOverflow(page);
      await choose(page, "es-CR");
    }
  }

  for (const [path, english, spanish, recovery] of [
    ["/map/xyz", "Page not found", "Página no encontrada", "/"],
    ["/media/not-found", "Capture unavailable", "Captura no disponible", "/gallery"],
    ["/media/00000000-0000-4000-8000-000000000000", "Capture unavailable", "Captura no disponible", "/gallery"],
  ]) {
    await page.goto(app + path);
    await page.getByRole("heading", { level: 1, name: spanish }).waitFor();
    await choose(page, "en");
    await page.getByRole("heading", { level: 1, name: english }).waitFor();
    assert.equal(await page.getByRole("main").locator("a").getAttribute("href"), recovery);
    await choose(page, "es-CR");
  }

  const gallery = "/gallery?beach=pavones&date=2000-03-01&edit=1#coastal-content";
  await page.goto(app + gallery);
  await page.locator("select[name='beach']").selectOption("tamarindo");
  await page.locator("input[name='date']").fill(DATE);
  const pageMarker = await page.locator("form[role='search']").elementHandle();
  await choose(page, "en");
  assert.equal(page.url(), app + gallery);
  assert.equal(await pageMarker?.evaluate((element) => element.isConnected), true);
  assert.equal(await page.locator("select[name='beach']").inputValue(), "tamarindo");
  assert.equal(await page.locator("input[name='date']").inputValue(), DATE);

  await page.context().setOffline(true);
  await languageButton(page, "es-CR").click();
  await page.getByRole("status").filter({ hasText: "Could not change the language." }).waitFor();
  assert.equal(await page.locator("input[name='date']").inputValue(), DATE);
  assert.equal(page.url(), app + gallery);
  await page.context().setOffline(false);

  // A lost action request while the browser still considers itself online.
  const rejectLocalePost = (route: Route) => route.request().method() === "POST"
    ? route.abort("internetdisconnected") : route.continue();
  await page.route("**/gallery?**", rejectLocalePost);
  await languageButton(page, "es-CR").click();
  await page.getByRole("status").filter({ hasText: "Could not change the language." }).waitFor();
  await page.unroute("**/gallery?**", rejectLocalePost);
  assert.equal(await pageMarker?.evaluate((element) => element.isConnected), true);
  assert.equal(await page.locator("input[name='date']").inputValue(), DATE);

  // Simulate blocked cookie writes without changing browser or auth storage.
  await page.evaluate(() => Object.defineProperty(document, "cookie", {
    configurable: true, get: () => "", set: () => undefined,
  }));
  await languageButton(page, "es-CR").click();
  await page.getByRole("status").filter({ hasText: "Could not change the language." }).waitFor();
  await page.evaluate(() => Reflect.deleteProperty(document, "cookie"));
  await languageIs(page, "en");
  assert.equal(await page.locator("input[name='date']").inputValue(), DATE);

  await page.getByRole("link", { name: "Beaches", exact: true }).click();
  await page.waitForURL("**/map");
  await choose(page, "es-CR");
  await page.goBack();
  assert.equal(page.url(), app + gallery);
  await page.getByRole("heading", { name: "Encuentre sus fotos y videos" }).waitFor();
  await languageIs(page, "es-CR");
  await page.goForward();
  await page.getByRole("heading", { name: "Actividad en las playas" }).waitFor();
  await languageIs(page, "es-CR");
  await page.reload();
  await languageIs(page, "es-CR");
  await page.getByRole("heading", { name: "Actividad en las playas" }).waitFor();
  assert.equal(await page.title(), "Actividad en las playas · BeachHero");
  await page.setViewportSize(VIEWPORT);
  const scroll = await page.evaluate(() => {
    window.scrollTo(0, 340);
    return window.scrollY;
  });
  assert.ok(scroll > 100);
  await languageButton(page, "en").evaluate((button: HTMLButtonElement) => button.focus({ preventScroll: true }));
  await page.keyboard.press("Space");
  await languageIs(page, "en");
  assert.equal(await page.evaluate(() => window.scrollY), scroll);
  assert.deepEqual(errors, []);
});

function fixtureAccounts() {
  const api = localUrl("NEXT_PUBLIC_SUPABASE_URL");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const database = process.env.SUPABASE_DB_URL ?? "";
  assert.ok(serviceKey);
  assert.notEqual(fixtureDatabaseUrl(database).port, "54322", "Use the disposable preview stack");
  const admin = createClient(api, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: pinnedFetch(api) },
  });
  const sql = createFixtureSql(database);
  return {
    admin,
    sql,
    accountFor: (email: string) => sql(`select i.account_id from beachhero_private.better_auth_identities i
      join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email }),
  };
}

function assertSpanishMail(message: Awaited<ReturnType<typeof mailLink>>) {
  assert.equal(message.subject, "Su enlace para ingresar a BeachHero");
  assert.ok(message.text.includes("Abra este enlace para continuar a BeachHero"),
    "Spanish sign-in email is missing its text introduction.");
  assert.ok(message.html.includes(">Continuar a BeachHero</a>"),
    "Spanish sign-in email is missing its button label.");
}

test("HERO-7: one account, bilingual emails, retained forms and a single mid-switch upload", { timeout: 150_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const inbox = localUrl("MAILPIT_URL");
  const { admin, sql, accountFor } = fixtureAccounts();
  const email = `hero-7-${randomUUID()}@example.test`;
  const nativeEmail = `hero-7-existing-${randomUUID()}@example.test`;
  const { data: native, error: nativeError } = await admin.auth.admin.createUser({ email: nativeEmail, email_confirm: true });
  assert.ifError(nativeError);
  assert.ok(native.user);
  const nativeId = native.user.id;
  t.after(async () => {
    for (const id of [accountFor(email), nativeId].filter(Boolean)) await deleteAccountAndMedia(admin, id);
  });

  const browser = await launchTestBrowser(t);
  const owner = await newMobilePage(browser, VIEWPORT);
  await owner.goto(app + "/login?next=%2Fupload&error=link");
  const signIn = owner.getByRole("form", { name: "Sign in with an email link" });
  await signIn.locator("input[type=email]").fill(email);
  await signIn.getByRole("checkbox").check();
  await owner.getByText("Use a password", { exact: true }).click();
  await owner.locator("details input[name=email]").fill(email);
  await owner.locator("details input[name=password]").fill("SyntheticPassword19");
  await choose(owner, "es-CR");
  await owner.getByRole("alert").filter({ hasText: "Este enlace no es válido o ya venció." }).waitFor();
  assert.equal(await owner.locator("details").getAttribute("open"), "");
  assert.equal(await owner.locator("details input[name=email]").inputValue(), email);
  assert.equal(await owner.locator("details input[name=password]").inputValue(), "SyntheticPassword19");
  const emailForm = owner.getByRole("form", { name: "Iniciar sesión con un enlace por correo" });
  assert.equal(await emailForm.locator("input[type=email]").inputValue(), email);
  assert.equal(await emailForm.getByRole("checkbox").isChecked(), true);
  await emailForm.getByRole("checkbox").uncheck();
  await emailForm.getByRole("button", { name: "Enviar enlace para ingresar" }).click();
  await emailForm.getByRole("status").filter({ hasText: "Revise su correo" }).waitFor();
  const message = await mailLink(inbox, app, email);
  assertSpanishMail(message);
  await choose(owner, "en");
  await owner.getByRole("status").filter({ hasText: "Check your email for a sign-in link." }).waitFor();
  await choose(owner, "es-CR");
  await redeem(owner, message.link, "/upload");
  await languageIs(owner, "es-CR");

  const caption = `HERO-7 sample ${randomUUID()}`;
  await owner.locator("input[type='file']").setInputFiles(PHOTO);
  await owner.locator("select[name=beach]").selectOption("pavones");
  await owner.locator("input[name=date]").fill(DATE);
  await owner.locator("textarea[name=caption]").fill(caption);
  await choose(owner, "en");
  assert.equal(await owner.locator("input[type=file]").evaluate((input: HTMLInputElement) => input.files?.[0]?.name), "synthetic-photo.jpg");
  assert.equal(await owner.locator("select[name=beach]").inputValue(), "pavones");
  assert.equal(await owner.locator("input[name=date]").inputValue(), DATE);
  assert.equal(await owner.locator("textarea[name=caption]").inputValue(), caption);

  const upload = new EventEmitter();
  const gate = Promise.withResolvers<void>();
  let puts = 0;
  let submittedMedia = "";
  await owner.route("**/api/upload/*", async (route) => {
    if (route.request().method() === "PUT") {
      puts++;
      submittedMedia = new URL(route.request().url()).pathname.split("/").at(-1)!;
      upload.emit("started");
      await gate.promise;
    }
    await route.continue();
  });
  const uploadStarted = once(upload, "started");
  await owner.getByRole("button", { name: "Upload and publish" }).click();
  const published = new EventEmitter();
  const finishPublishing = Promise.withResolvers<void>();
  const publishedLink = owner.getByRole("link", { name: "View it", exact: true });
  let publishPosts = 0;
  const publishStarted = once(published, "started");
  try {
    await uploadStarted;
    await owner.getByRole("progressbar", { name: "Uploading…" }).waitFor();
    await choose(owner, "es-CR");
    await owner.getByRole("progressbar", { name: "Subiendo el archivo…" }).waitFor();
    await owner.route(app + "/upload", async (route) => {
      if (route.request().method() === "POST" && ++publishPosts === 1) {
        published.emit("started");
        await finishPublishing.promise;
      }
      await route.continue();
    });
    gate.resolve();
    await publishStarted;
    await owner.getByRole("progressbar", { name: "Publicando…" }).waitFor();
    await languageButton(owner, "en").click();
  } finally {
    gate.resolve();
    finishPublishing.resolve();
  }
  await publishedLink.waitFor();
  await languageIs(owner, "en");
  assert.equal(puts, 1);
  assert.equal(publishPosts, 2, "one publish and one language action");
  await owner.unroute(app + "/upload");
  await choose(owner, "es-CR");
  assert.equal(sql("select count(*) from public.media where id = :'id' and caption = :'caption' and status = 'published';",
    { id: submittedMedia, caption }), "1");
  const detail = `/media/${submittedMedia}`;
  await owner.getByRole("link", { name: "Ver la captura" }).click();
  await owner.getByRole("heading", { name: caption }).waitFor();
  await owner.getByRole("link", { name: "Descargar foto" }).waitFor();
  await owner.locator("textarea[name=caption]").fill("Unsaved owner caption");
  await choose(owner, "en");
  assert.equal(await owner.locator("textarea[name=caption]").inputValue(), "Unsaved owner caption");
  await choose(owner, "es-CR");
  await assertNoOverflow(owner);

  await owner.goto(app + "/me?error=legacy-text");
  await owner.getByRole("alert").filter({ hasText: "Algo salió mal." }).waitFor();
  await owner.getByRole("heading", { name: "Mis publicaciones" }).waitFor();
  await owner.getByRole("link", { name: caption }).waitFor();
  await choose(owner, "en");
  await owner.getByRole("alert").filter({ hasText: "Something went wrong." }).waitFor();
  await choose(owner, "es-CR");
  await owner.goto(app + "/mod");
  await owner.getByRole("alert").filter({ hasText: "Solo el equipo de moderación puede revisar reportes." }).waitFor();

  await owner.goto(app + "/settings");
  await owner.getByRole("button", { name: "Enviar enlace de verificación" }).click();
  await owner.getByRole("status").filter({ hasText: "Revise su correo" }).waitFor();
  const settingsMail = await mailLink(inbox, app, email, message.id);
  assertSpanishMail(settingsMail);
  await redeem(owner, settingsMail.link, "/settings");
  await owner.locator("input[name=password]").fill("SyntheticPassword22");
  await owner.locator("input[name=confirm]").fill("SyntheticPassword23");
  await choose(owner, "en");
  assert.equal(await owner.locator("input[name=password]").inputValue(), "SyntheticPassword22");
  assert.equal(await owner.locator("input[name=confirm]").inputValue(), "SyntheticPassword23");
  await owner.getByRole("button", { name: "Enable password sign-in" }).click();
  await owner.getByRole("alert").filter({ hasText: "Enter the same password in both fields." }).waitFor();
  await choose(owner, "es-CR");
  await owner.getByRole("alert").filter({ hasText: "Ingrese la misma contraseña en los dos campos." }).waitFor();
  await owner.getByRole("button", { name: "Cerrar sesión" }).click();
  await owner.waitForURL(app + "/");
  await languageIs(owner, "es-CR");

  // A separate existing account redeems an English BeachHero link, then uses
  // the provider-owned confirmation link and keeps its moderator permissions.
  sql("update public.profiles set is_moderator = true where id = :'id';", { id: nativeId });
  const viewer = await newMobilePage(browser, { width: 390, height: 844 });
  await viewer.goto(app + "/login?next=" + encodeURIComponent(detail));
  await requestLink(viewer, nativeEmail);
  const english = await mailLink(inbox, app, nativeEmail);
  assert.equal(english.subject, "Your BeachHero sign-in link");
  assert.ok(english.html.includes(">Continue to BeachHero</a>"),
    "English sign-in email is missing its button label.");
  await redeem(viewer, english.link, "/auth/link-existing");
  await viewer.getByRole("heading", { name: "Link your existing BeachHero account" }).waitFor();
  await choose(viewer, "es-CR");
  await viewer.getByRole("heading", { name: "Vincule su cuenta de BeachHero" }).waitFor();
  await assertNoOverflow(viewer);
  await viewer.getByRole("button", { name: "Enviar enlace para confirmar mi cuenta" }).click();
  await viewer.getByRole("status").filter({ hasText: "Revise su correo" }).waitFor();
  const nativeMail = await mailLink(inbox, localUrl("NEXT_PUBLIC_SUPABASE_URL"), nativeEmail, english.id, true);
  await viewer.goto(nativeMail.link.href);
  await viewer.waitForURL(app + detail);
  assert.equal(accountFor(nativeEmail), nativeId);
  await languageIs(viewer, "es-CR");

  await viewer.locator("select[name=reason]").selectOption("privacy");
  await viewer.locator("textarea[name=details]").fill("Unsaved report details");
  await viewer.locator("input[name=reason]").fill("Unsaved hide reason");
  await choose(viewer, "en");
  assert.equal(await viewer.locator("select[name=reason]").inputValue(), "privacy");
  assert.equal(await viewer.locator("textarea[name=details]").inputValue(), "Unsaved report details");
  assert.equal(await viewer.locator("input[name=reason]").inputValue(), "Unsaved hide reason");
  await choose(viewer, "es-CR");
  await assertNoOverflow(viewer);
  const modPath = "/mod?before=2026-01-01T00%3A00%3A00Z%7C00000000-0000-4000-8000-000000000000#unfinished-hides";
  await viewer.goto(app + modPath);
  await viewer.getByRole("heading", { name: "Reportes abiertos" }).waitFor();
  await assertNoOverflow(viewer);
  await choose(viewer, "en");
  assert.equal(viewer.url(), app + modPath);
  await viewer.getByRole("heading", { name: "Open reports" }).waitFor();
  await assertNoOverflow(viewer);
});
