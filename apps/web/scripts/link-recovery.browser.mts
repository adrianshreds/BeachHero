// HERO-11: the emailed sign-in button, pressed the way people press it: from a mail page on another site, in the
// browser that asked (works, in the same tab or a new one), in another browser or by a link scanner (refused before
// anything is used, no email, no session; the page offers both ways on), and late in the browser that asked (told
// the code expired, not that the browser is wrong). Local fixtures only: a disposable stack, a local inbox and a
// stand-in mail page on localhost, which is another site than the app's 127.0.0.1.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import type { Browser, Page } from "playwright";
import { assertGuest, launchTestBrowser, localUrl } from "./lib/browser-harness.mts";
import { mailLink, requestLink, typeCode } from "./lib/browser-email-auth.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";

let fx: BrowserStack;
let mailSite: Server;
let mailOrigin: string;
let mailHtml = "";
before(async () => {
  fx = await startBrowserStack();
  mailSite = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(mailHtml);
  });
  await new Promise<void>((resolve) => mailSite.listen(0, "127.0.0.1", resolve));
  mailOrigin = `http://localhost:${(mailSite.address() as AddressInfo).port}`;
});
after(async () => { mailSite?.close(); await fx?.stop(); });
// One client address (loopback) asks for more emails here than one client may in 15 minutes across the suites.
beforeEach(async () => { await fx.operator.query("delete from better_auth.auth_budget where starts_with(bucket, 'mail:client:')"); });

const VIEWPORT = { width: 390, height: 844 };
const TITLE = "This button works only in the browser where you asked for the code, for 5 minutes.";
const BACK = "Asked on another device or browser? Go back to that page and type the 8-character code from the email there.";
const FRESH = "Or enter your email below to get a new code for this browser.";
const PENDING = "This browser is waiting for a different code: type that one below, or choose “Use a different email” to start over and get a new code here.";

const accountFor = (email: string) => fx.sql(`select i.account_id from beachhero_private.better_auth_identities i
  join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
function forget(t: TestContext, ...emails: string[]) {
  t.after(async () => { for (const email of emails) { const id = accountFor(email); if (id) await fx.cleanup(id); } });
}
const rows = async () => Number((await fx.operator.query("select count(*) n from better_auth.sign_in_code")).rows[0].n);
const sessions = async (email: string) => Number((await fx.operator.query(
  `select count(*) n from better_auth.session s join better_auth."user" u on u.id = s."userId" where u.email = $1`, [email])).rows[0].n);
const signedIn = async (page: Page) => (await page.context().cookies()).some((cookie) => cookie.name.endsWith("session_token"));
const where = (page: Page) => { const url = new URL(page.url()); return url.pathname + url.search; };

/** A browser of its own (its own cookie jar), with one tab; more tabs open in the same context. */
async function newBrowser(browser: Browser, locale = "en-US") {
  const context = await browser.newContext({ viewport: VIEWPORT, locale, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  return page;
}

/** Opens the stand-in mail page in a new tab of `page`'s browser and presses the button: a cross-site top-level navigation. */
async function pressButton(page: Page, link: URL, { newTab = false } = {}) {
  mailHtml = `<!doctype html><title>Mail</title><a id="button" href="${link.href.replaceAll("&", "&amp;")}"${newTab ? ' target="_blank" rel="noopener"' : ""}>Log in</a>`;
  const mail = await page.context().newPage();
  mail.setDefaultTimeout(8_000);
  await mail.goto(mailOrigin);
  const arrived = (tab: Page) => tab.waitForURL((url) => url.origin !== mailOrigin && !url.pathname.startsWith("/auth/"));
  if (!newTab) {
    await Promise.all([arrived(mail), mail.click("#button")]);
    return mail;
  }
  const [tab] = await Promise.all([page.context().waitForEvent("page"), mail.click("#button")]);
  tab.setDefaultTimeout(8_000);
  await arrived(tab);
  return tab;
}

test("the browser that asked: the button from a mail page on another site signs in, in the same tab and in a new tab", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  for (const newTab of [false, true]) {
    const email = `same-${randomUUID()}@example.test`;
    forget(t, email);
    const page = await newBrowser(browser);
    await page.goto(`${app}/login?next=%2Fupload`);
    await requestLink(page, email);
    const mail = await mailLink(fx.inbox, app, email);
    const landed = await pressButton(page, mail.link, { newTab });
    assert.equal(where(landed), "/upload", `new tab: ${newTab}`);
    assert.ok(await signedIn(landed));
    assert.equal(await sessions(email), 1);
    await page.context().close();
  }
});

test("another browser or a scanner: refused before anything is used; the original code still works, and a fresh code works here", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `elsewhere-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const asked = await newBrowser(browser);
  await asked.goto(`${app}/login?next=%2Fupload`);
  await requestLink(asked, email);
  const first = await mailLink(fx.inbox, app, email);
  const before = { rows: await rows(), mails: fx.inbox.to(email).length };

  // A link scanner fetches the button with no cookies: sent to the same page, nothing sent or used.
  const scanned = await fetch(first.link, { redirect: "manual" });
  assert.equal(scanned.status, 303);
  assert.equal(scanned.headers.get("location"), "/login?next=%2Fupload&error=browser");
  assert.equal(scanned.headers.get("set-cookie"), null);

  // Another browser: the same page, which says why and offers both ways on, with focus on the message.
  const other = await newBrowser(browser);
  const refused = await pressButton(other, first.link);
  assert.equal(where(refused), "/login?next=%2Fupload&error=browser");
  const alert = refused.locator("main").getByRole("alert");
  await alert.filter({ hasText: TITLE }).waitFor();
  assert.deepEqual(await alert.getByRole("listitem").allTextContents(), [BACK, FRESH]);
  await refused.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  const page = await refused.content();
  assert.equal(page.includes(first.link.searchParams.get("token")!), false, "the page does not echo the token");
  assert.equal(page.includes(email), false, "or the address");
  await assertGuest(refused);
  assert.equal(await signedIn(refused), false);
  // The next stop after the message is the address field of the form that sends a fresh code.
  await refused.keyboard.press("Tab");
  assert.equal(await refused.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type), "email");
  await sleep(1_000);
  assert.deepEqual({ rows: await rows(), mails: fx.inbox.to(email).length }, before, "no email sent and the code not used");
  assert.equal(await sessions(email), 0);

  // A fresh code for this browser, through the usual form: the message goes and does not come back on reload.
  await requestLink(refused, email);
  assert.equal(await alert.count(), 0);
  assert.equal(new URL(refused.url()).searchParams.has("error"), false);
  await refused.reload();
  await refused.getByRole("heading", { name: "Check your email" }).waitFor();
  assert.equal(await alert.count(), 0);
  const fresh = await mailLink(fx.inbox, app, email, first.id);
  assert.notEqual(fresh.code, first.code);
  await typeCode(refused, fresh.code, "/upload");
  assert.ok(await signedIn(refused));

  // The first browser's code was not touched by any of that.
  await typeCode(asked, first.code, "/upload");
  assert.ok(await signedIn(asked));
  assert.equal(await sessions(email), 2);
});

test("the browser that asked, pressing the button after the code ran out: told it expired, with the destination kept", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `late-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newBrowser(browser);
  await page.goto(`${app}/login?next=%2Fme`);
  await requestLink(page, email);
  const mail = await mailLink(fx.inbox, app, email);
  // The binding outlives the code by far (a day), so a late press in this browser still reaches the code check.
  const binding = (await page.context().cookies()).find((cookie) => cookie.name === "bh-link-intent");
  assert.ok(binding && binding.httpOnly && binding.sameSite === "Lax" && binding.path === "/auth/callback");
  assert.ok(binding.expires * 1000 - Date.now() > 23 * 3600_000, "the binding lasts about a day");
  await fx.operator.query("update better_auth.sign_in_code set expires_at = now() - interval '1 second'");
  const landed = await pressButton(page, mail.link);
  assert.equal(where(landed), "/login?next=%2Fme&error=link");
  await landed.locator("main").getByRole("alert").filter({ hasText: "This link has expired or was already used. Request a new code." }).waitFor();
  assert.equal(await signedIn(landed), false);
  assert.equal(await sessions(email), 0);
});

test("Spanish: the refused button's page says the same in es-CR", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newBrowser(browser);
  await page.context().addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
  await page.goto(`${app}/login?next=%2Fupload&error=browser`);
  const alert = page.locator("main").getByRole("alert");
  await alert.filter({ hasText: "Este botón solo funciona en el navegador donde solicitó el código, durante 5 minutos." }).waitFor();
  assert.deepEqual(await alert.getByRole("listitem").allTextContents(), [
    "¿Lo solicitó en otro dispositivo o navegador? Vuelva a esa página y escriba ahí el código de 8 caracteres del correo.",
    "O ingrese su correo aquí abajo para recibir un código nuevo para este navegador.",
  ]);
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  // A browser waiting for a code of its own is told to type that one or start over.
  await page.context().addCookies([{ name: "bh-locale", value: "en", url: app }]);
  await page.goto(`${app}/login`);
  await requestLink(page, `spanish-${randomUUID()}@example.test`);
  await page.context().addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
  await page.goto(`${app}/login?next=%2Fupload&error=browser`);
  await page.getByRole("heading", { name: "Revise su correo" }).waitFor();
  assert.equal((await alert.getByRole("listitem").allTextContents())[1],
    "Este navegador espera otro código: escríbalo abajo, o elija “Usar otro correo” para empezar de nuevo y recibir un código nuevo aquí.");
});

test("both browsers waiting for a code: A's button in B is refused, B keeps its code and the message through a reload, and starting over is B's choice", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const emailA = `pending-a-${randomUUID()}@example.test`;
  const emailB = `pending-b-${randomUUID()}@example.test`;
  forget(t, emailA, emailB);
  const browser = await launchTestBrowser(t);
  const a = await newBrowser(browser);
  const b = await newBrowser(browser);
  const start = await rows();
  await a.goto(`${app}/login?next=%2Fupload`);
  await requestLink(a, emailA);
  const mailA = await mailLink(fx.inbox, app, emailA);
  await b.goto(`${app}/login?next=%2Fupload`);
  await requestLink(b, emailB);
  const mailB = await mailLink(fx.inbox, app, emailB);
  const before = { rows: await rows(), a: fx.inbox.to(emailA).length, b: fx.inbox.to(emailB).length };
  assert.equal(before.rows, start + 2, "a code row for each browser");

  // A's button in B (a new tab of B's browser, from the mail page): refused; B's own code step, with the matching way on.
  const refused = await pressButton(b, mailA.link);
  assert.equal(where(refused), "/login?next=%2Fupload&error=browser");
  const alert = refused.locator("main").getByRole("alert");
  const items = () => alert.getByRole("listitem").allTextContents();
  await alert.filter({ hasText: TITLE }).waitFor();
  await refused.getByRole("heading", { name: "Check your email" }).waitFor();
  assert.deepEqual(await items(), [BACK, PENDING]);
  assert.equal(await refused.getByRole("form", { name: "Sign in with an email code" }).count(), 0, "no address form is promised or shown");
  await refused.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  // The message stays in the address bar and through a reload; nothing was sent, used or dropped.
  await sleep(500);
  assert.equal(where(refused), "/login?next=%2Fupload&error=browser");
  await refused.reload();
  await alert.filter({ hasText: TITLE }).waitFor();
  assert.deepEqual(await items(), [BACK, PENDING]);
  assert.equal(where(refused), "/login?next=%2Fupload&error=browser");
  assert.deepEqual({ rows: await rows(), a: fx.inbox.to(emailA).length, b: fx.inbox.to(emailB).length }, before);
  assert.equal(await sessions(emailA) + await sessions(emailB), 0);

  // Starting over is B's own choice: back to the address form, the message (now pointing at that form) and the
  // address-bar flag stay, through a reload too. Only B's code is dropped.
  await refused.getByRole("button", { name: "Use a different email" }).click();
  const form = refused.getByRole("form", { name: "Sign in with an email code" });
  await form.waitFor();
  await refused.waitForFunction(() => document.activeElement?.getAttribute("type") === "email");
  assert.deepEqual(await items(), [BACK, FRESH]);
  assert.equal(where(refused), "/login?next=%2Fupload&error=browser");
  assert.equal(await rows(), start + 1, "B's code is dropped; A's stays");
  await refused.reload();
  await form.waitFor();
  assert.deepEqual(await items(), [BACK, FRESH]);

  // A fresh request here moves on to typing a code: now the message goes, also from the address bar and a reload.
  await requestLink(refused, emailA);
  assert.equal(await alert.count(), 0);
  assert.equal(new URL(refused.url()).searchParams.has("error"), false);
  await refused.reload();
  await refused.getByRole("heading", { name: "Check your email" }).waitFor();
  assert.equal(await alert.count(), 0);
  const fresh = await mailLink(fx.inbox, app, emailA, mailA.id);
  await typeCode(refused, fresh.code, "/upload");
  assert.ok(await signedIn(refused));
  // A's original code still works where it was asked for; B's dropped code is gone.
  await typeCode(a, mailA.code, "/upload");
  assert.ok(await signedIn(a));
  assert.equal(await sessions(emailA), 2);
  assert.equal(await sessions(emailB), 0);
  assert.ok(mailB.code);
});
