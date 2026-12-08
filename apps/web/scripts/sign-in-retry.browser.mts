// HERO-22: a sign-in that hits a passing fault is kept for a retry, and an emailed button goes where its own
// request asked. The fault is the real one: another session holds the mailbox lock longer than the app waits for
// it (4 seconds), so the app's own lock timeout fires. A failing mail server is the local inbox turning the
// address away. Local fixtures only: a disposable stack, a local inbox and a stand-in mail page on localhost.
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
beforeEach(async () => { await fx.operator.query("delete from better_auth.auth_budget where starts_with(bucket, 'mail:client:')"); });

const VIEWPORT = { width: 390, height: 844 };
const BUSY = "Sign-in is temporarily unavailable. Try again in a moment.";
const BUSY_ES = "El inicio de sesión no está disponible por el momento. Inténtelo de nuevo en unos instantes.";
const WRONG = "That code did not work. Check it and try again, or ask for a new code.";
const EXPIRED = "This link has expired or was already used. Request a new code.";

const accountFor = async (email: string) => (await fx.operator.query(`select i.account_id from beachhero_private.better_auth_identities i
  join better_auth."user" u on u.id = i.subject where u.email = $1`, [email])).rows[0]?.account_id as string | undefined;
function forget(t: TestContext, ...emails: string[]) {
  t.after(async () => { for (const email of emails) { const id = await accountFor(email); if (id) await fx.cleanup(id); } });
}
const rows = async () => Number((await fx.operator.query("select count(*) n from better_auth.sign_in_code")).rows[0].n);
const sessions = async (email: string) => Number((await fx.operator.query(
  `select count(*) n from better_auth.session s join better_auth."user" u on u.id = s."userId" where u.email = $1`, [email])).rows[0].n);
const signedIn = async (page: Page) => (await page.context().cookies()).some((cookie) => cookie.name.endsWith("session_token"));
const where = (page: Page) => { const url = new URL(page.url()); return url.pathname + url.search; };

/** Another session takes the mailbox lock and keeps it until the returned function is called. */
async function holdMailbox(t: TestContext, email: string) {
  const client = await fx.operator.connect();
  await client.query("begin");
  await client.query("select beachhero_private.lock_auth_mailbox($1)", [email]);
  let held = true;
  const release = async () => {
    if (!held) return;
    held = false;
    await client.query("rollback").finally(() => client.release());
  };
  t.after(release);
  return release;
}

async function newBrowser(browser: Browser, locale = "en-US") {
  const context = await browser.newContext({ viewport: VIEWPORT, locale, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  return page;
}

/** Opens the stand-in mail page in a new tab of `page`'s browser and presses the button: a cross-site top-level navigation. */
async function pressButton(page: Page, link: URL) {
  mailHtml = `<!doctype html><title>Mail</title><a id="button" href="${link.href.replaceAll("&", "&amp;")}">Log in</a>`;
  const mail = await page.context().newPage();
  mail.setDefaultTimeout(12_000);
  await mail.goto(mailOrigin);
  await Promise.all([mail.waitForURL((url) => url.origin !== mailOrigin && !url.pathname.startsWith("/auth/")), mail.click("#button")]);
  return mail;
}

/** A code of the right shape that is not `code`. */
const wrongFor = (code: string) => (code.startsWith("A") ? "B" : "A") + code.slice(1);

/** Types `code` and waits for the answer of the server action; returns its HTTP status. */
async function submitCode(page: Page, code: string, { form = "Check your email", label = "Login code", button = "Sign in" } = {}) {
  const step = page.getByRole("form", { name: form });
  await step.getByLabel(label).fill(code);
  const answered = page.waitForResponse((response) => response.request().method() === "POST");
  await step.getByRole("button", { name: button, exact: true }).tap();
  return (await answered).status();
}

test("a typed code during a passing fault: told to try again with focus on the message, nothing used, no try counted; the same code then signs in", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `retry-code-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newBrowser(browser);
  await page.goto(`${app}/login?next=%2Fupload`);
  await requestLink(page, email);
  const mail = await mailLink(fx.inbox, app, email);
  const step = page.getByRole("form", { name: "Check your email" });
  const alert = step.getByRole("alert");
  const field = step.getByLabel("Login code");

  // Four misses: one short of the limit that drops the code.
  for (let miss = 0; miss < 4; miss++) {
    assert.equal(await submitCode(page, wrongFor(mail.code)), 200);
    await alert.filter({ hasText: WRONG }).waitFor();
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "code");
  }

  // The right code while the mailbox is locked elsewhere: an ordinary answer (not a server error) that says try again.
  const rowsBefore = await rows();
  const release = await holdMailbox(t, email);
  const started = Date.now();
  assert.equal(await submitCode(page, mail.code), 200, "the action answers normally");
  await alert.filter({ hasText: BUSY }).waitFor();
  assert.ok(Date.now() - started >= 3_500, "the app waited for the lock before giving up");
  assert.equal(await field.getAttribute("aria-invalid"), null, "the code typed is not marked wrong");
  // Focus goes to the message (it is not about what was typed); the field is right before it and still usable.
  await page.waitForFunction(() => document.activeElement?.id === "code-error" && document.activeElement.getAttribute("role") === "alert");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "code", "Shift+Tab is back in the field");
  const box = await alert.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= VIEWPORT.width && box.y + box.height <= VIEWPORT.height, `the message is on screen: ${JSON.stringify(box)}`);
  assert.equal(where(page), "/login?next=%2Fupload", "still on the code step");
  assert.equal(await signedIn(page), false);
  assert.equal(await sessions(email), 0);
  assert.equal(await rows(), rowsBefore, "the code was not used");
  await release();

  // The fault has passed: the same code (a fifth miss would have dropped it, so that try was given back) signs in.
  await typeCode(page, mail.code, "/upload");
  assert.ok(await signedIn(page));
  assert.equal(await sessions(email), 1);
  assert.equal(await rows(), rowsBefore - 1, "and now it is used");
});

test("the button during a passing fault: back to sign-in with the message and nothing used; the same button then works once", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `retry-button-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newBrowser(browser);
  await page.goto(`${app}/login?next=%2Fupload`);
  await requestLink(page, email);
  const mail = await mailLink(fx.inbox, app, email);
  const rowsBefore = await rows();

  const release = await holdMailbox(t, email);
  const busy = await pressButton(page, mail.link);
  assert.equal(where(busy), "/login?next=%2Fupload&error=busy");
  const alert = busy.locator("main").getByRole("alert");
  await alert.filter({ hasText: BUSY }).waitFor();
  await busy.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  const html = await busy.content();
  assert.equal(html.includes(mail.link.searchParams.get("token")!), false, "the page does not echo the token");
  assert.equal(html.includes(email), false, "or the address");
  await assertGuest(busy);
  assert.equal(await signedIn(busy), false);
  assert.equal(await sessions(email), 0);
  assert.equal(await rows(), rowsBefore, "the code was not used");
  await release();

  const landed = await pressButton(page, mail.link);
  assert.equal(where(landed), "/upload");
  assert.ok(await signedIn(landed));
  assert.equal(await sessions(email), 1);
  assert.equal(await rows(), rowsBefore - 1);
  // A second press finds nothing to use: no second session.
  await pressButton(page, mail.link);
  assert.equal(await sessions(email), 1, "the button works once");
});

test("the button during a passing fault, then the typed code from the same email: the code still works", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `retry-mixed-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newBrowser(browser);
  await page.goto(`${app}/login?next=%2Fupload`);
  await requestLink(page, email);
  const mail = await mailLink(fx.inbox, app, email);
  const release = await holdMailbox(t, email);
  const busy = await pressButton(page, mail.link);
  assert.equal(where(busy), "/login?next=%2Fupload&error=busy");
  await release();
  await busy.close();
  await typeCode(page, mail.code, "/upload");
  assert.ok(await signedIn(page));
  assert.equal(await sessions(email), 1);
  // And the button is then used up with it.
  const replay = await pressButton(page, mail.link);
  assert.notEqual(where(replay), "/settings");
  assert.equal(await sessions(email), 1);
});

/**
 * Tab A asks for a code on its way to /upload; tab B of the same browser, on its way to /settings, asks for a new
 * code after the pause. `fail` makes B's email fail (or not), and the test returns A's original email and what B got.
 */
async function twoTabs(t: TestContext, label: string, fail: "lock" | "mail" | null, next = "/upload") {
  const app = localUrl("APP_URL");
  const email = `two-tabs-${label}-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const a = await newBrowser(browser);
  await a.goto(`${app}/login?${new URLSearchParams({ next })}`);
  await requestLink(a, email);
  const first = await mailLink(fx.inbox, app, email);
  const b = await a.context().newPage();
  b.setDefaultTimeout(12_000);
  await b.goto(`${app}/login?next=%2Fsettings`);
  await b.getByRole("heading", { name: "Check your email" }).waitFor();
  await b.getByRole("status").filter({ hasText: "You can ask for a new code now." }).waitFor({ timeout: 45_000 });
  const sent = fx.inbox.to(email).length;
  const release = fail === "lock" ? await holdMailbox(t, email) : async () => undefined;
  if (fail === "mail") { fx.inbox.refuse.add(email); t.after(() => { fx.inbox.refuse.delete(email); }); }
  const answered = b.waitForResponse((response) => response.request().method() === "POST");
  await b.getByRole("button", { name: "Send a new code" }).tap();
  assert.equal((await answered).status(), 200);
  // Whatever happened to the email, B is told the same thing.
  await b.getByRole("status").filter({ hasText: "We sent you a new code." }).waitFor();
  await release();
  fx.inbox.refuse.delete(email);
  await sleep(fail ? 1_000 : 0);
  return { app, email, a, b, first, sent };
}

for (const fail of ["lock", "mail"] as const) {
  test(`a new code asked in another tab whose email fails (${fail === "lock" ? "mailbox locked" : "mail server refuses"}): the first email's button still goes where it was asked`, { timeout: 120_000 }, async (t) => {
    const { email, a, first, sent } = await twoTabs(t, fail, fail);
    assert.equal(fx.inbox.to(email).length, sent, "no new email arrived");
    const landed = await pressButton(a, first.link);
    assert.equal(where(landed), "/upload", "the destination of the request that sent this email, not the later tab's");
    assert.ok(await signedIn(landed));
    assert.equal(await sessions(email), 1);
  });
}

test("a new code asked in another tab that is sent: its button goes to that tab's destination, and the first email is dead", { timeout: 120_000 }, async (t) => {
  const { app, email, a, first, sent } = await twoTabs(t, "sent", null);
  const second = await mailLink(fx.inbox, app, email, String(sent - 1));
  assert.notEqual(second.code, first.code);
  const refused = await pressButton(a, first.link);
  assert.equal(new URL(refused.url()).pathname, "/login");
  assert.equal(new URL(refused.url()).searchParams.get("error"), "link");
  await refused.locator("main").getByRole("alert").filter({ hasText: EXPIRED }).waitFor();
  assert.equal(await signedIn(refused), false);
  const landed = await pressButton(a, second.link);
  assert.equal(where(landed), "/settings");
  assert.ok(await signedIn(landed));
  assert.equal(await sessions(email), 1);
});

test("a long destination the sign-in page accepts stays with the first email after another tab's resend is refused", { timeout: 120_000 }, async (t) => {
  // Review finding: an accepted 2,091-character internal destination was dropped from the code and the shared
  // cookie (now /settings from the other tab) decided where the first email led.
  const accepted = `/gallery?beach=uvita&note=${"x".repeat(2065)}`;
  assert.equal(accepted.length, 2091);
  const { email, a, first, sent } = await twoTabs(t, "long", "mail", accepted);
  assert.equal(fx.inbox.to(email).length, sent, "no new email arrived");
  const landed = await pressButton(a, first.link);
  assert.equal(where(landed), accepted, "the first request's own destination, whole");
  assert.ok(await signedIn(landed));
  assert.equal(await sessions(email), 1);
});

/** Waits until a request of the app is queued behind the mailbox lock that `holdMailbox` holds. */
async function waitingOnLock() {
  for (let attempt = 0; attempt < 40; attempt++) {
    const { rows: [{ n }] } = await fx.operator.query("select count(*)::int n from pg_locks where locktype = 'advisory' and not granted");
    if (n > 0) return;
    await sleep(100);
  }
  throw new Error("No sign-in is waiting on the mailbox lock");
}

for (const misses of [3, 4] as const) {
  test(`${misses} misses, the right code waiting on the lock, one more miss from another tab: ${misses === 3 ? "the code and its button still work" : "the fifth miss still ends the code"}`, { timeout: 90_000 }, async (t) => {
    const app = localUrl("APP_URL");
    const email = `inflight-${misses}-${randomUUID()}@example.test`;
    forget(t, email);
    const browser = await launchTestBrowser(t);
    const a = await newBrowser(browser);
    await a.goto(`${app}/login?next=%2Fupload`);
    await requestLink(a, email);
    const mail = await mailLink(fx.inbox, app, email);
    const stepA = a.getByRole("form", { name: "Check your email" });
    for (let miss = 0; miss < misses; miss++) {
      await submitCode(a, wrongFor(mail.code));
      await stepA.getByRole("alert").filter({ hasText: WRONG }).waitFor();
    }
    // Tab B of the same browser is on the same code step.
    const b = await a.context().newPage();
    b.setDefaultTimeout(12_000);
    await b.goto(`${app}/login?next=%2Fupload`);
    await b.getByRole("heading", { name: "Check your email" }).waitFor();

    const release = await holdMailbox(t, email);
    const answerA = submitCode(a, mail.code);
    await waitingOnLock();
    assert.equal(await submitCode(b, wrongFor(mail.code)), 200);
    await b.getByRole("form", { name: "Check your email" }).getByRole("alert").filter({ hasText: WRONG }).waitFor();
    assert.equal(await answerA, 200);
    await stepA.getByRole("alert").filter({ hasText: BUSY }).waitFor();
    await release();
    assert.equal(await sessions(email), 0);

    if (misses === 3) {
      // Four actual misses: the code and its button are alive. The button signs in, once.
      const landed = await pressButton(a, mail.link);
      assert.equal(where(landed), "/upload");
      assert.ok(await signedIn(landed));
      assert.equal(await sessions(email), 1);
    } else {
      // Five actual misses end the code and its button, as before.
      await submitCode(a, mail.code);
      await stepA.getByRole("alert").filter({ hasText: WRONG }).waitFor();
      const refused = await pressButton(a, mail.link);
      assert.equal(new URL(refused.url()).searchParams.get("error"), "link");
      assert.equal(await signedIn(refused), false);
      assert.equal(await sessions(email), 0);
    }
  });
}

test("Spanish: the retry message in es-CR, on the button's page and on the code step after switching language", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const page = await newBrowser(browser);
  await page.context().addCookies([{ name: "bh-locale", value: "es-CR", url: app }]);
  await page.goto(`${app}/login?next=%2Fupload&error=busy`);
  const main = page.locator("main");
  await main.getByRole("alert").filter({ hasText: BUSY_ES }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  // Switching language rewrites the message in place.
  await page.getByRole("button", { name: "English", exact: true }).click();
  await main.getByRole("alert").filter({ hasText: BUSY }).waitFor();

  // A code asked for in English, typed after switching to Spanish while the mailbox is locked elsewhere.
  const email = `retry-es-${randomUUID()}@example.test`;
  forget(t, email);
  await page.goto(`${app}/login?next=%2Fupload`);
  await requestLink(page, email);
  const mail = await mailLink(fx.inbox, app, email);
  await page.getByRole("button", { name: "Español", exact: true }).click();
  await page.getByRole("heading", { name: "Revise su correo" }).waitFor();
  const release = await holdMailbox(t, email);
  const spanish = { form: "Revise su correo", label: "Código para ingresar", button: "Ingresar" };
  assert.equal(await submitCode(page, mail.code, spanish), 200);
  await page.getByRole("form", { name: "Revise su correo" }).getByRole("alert").filter({ hasText: BUSY_ES }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "code-error");
  assert.equal(await page.evaluate(() => document.documentElement.lang), "es-CR");
  await release();
  await submitCode(page, mail.code, spanish);
  await page.waitForURL((url) => url.pathname === "/upload");
  assert.ok(await signedIn(page));
});
