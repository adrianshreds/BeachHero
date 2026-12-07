// Sign-in by emailed code, in real browsers against the built app, a local inbox and a disposable database:
// the code is typed on the page that asked for it (so it works when the email is read on another device), the
// emailed button works only in the browser that asked, and a password stays available as the second way in.
// Synthetic addresses only; nothing leaves the machine.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { after, before, beforeEach, test, type TestContext } from "node:test";
import { hashPassword } from "better-auth/crypto";
import type { Page } from "playwright";
import { assertGuest, assertNoOverflow, launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { mailLink, redeem, requestLink, typeCode } from "./lib/browser-email-auth.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });
// Every request here comes from one client address (loopback), and this file asks for more emails than one client
// may in 15 minutes (24). Each test starts a fresh 15-minute client window; the per-mailbox and daily limits stay.
beforeEach(async () => { await fx.operator.query("delete from better_auth.auth_budget where starts_with(bucket, 'mail:client:')"); });

const VIEWPORT = { width: 375, height: 844 };
const wrongCode = (not: string) => (not === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA");
const WRONG = /That code did not work\. Check it and try again, or ask for a new code\./;
const accountFor = (email: string) => fx.sql(`select i.account_id from beachhero_private.better_auth_identities i
  join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email });
function forget(t: TestContext, ...emails: string[]) {
  t.after(async () => { for (const email of emails) { const id = accountFor(email); if (id) await fx.cleanup(id); } });
}
/**
 * The email as the built app sent it carries the approved Coastal logo inside the message (an inline image under
 * one fixed Content-ID) and asks the reader's mail app for no remote file.
 */
function assertInlineLogo(email: string) {
  const { raw, html } = fx.inbox.to(email).at(-1)!;
  assert.match(raw, /^content-type:\s*multipart\/related/im, "html and logo travel together");
  const part = raw.split(/\r\n--[^\r\n]+\r\n/).find((piece) => /^content-type:\s*image\/png/im.test(piece));
  assert.ok(part, "the message has the logo image");
  const [headers, body] = [part.slice(0, part.indexOf("\r\n\r\n")), part.slice(part.indexOf("\r\n\r\n") + 4)];
  assert.match(headers, /^content-id:\s*<beachhero-logo@beachhero\.app>/im);
  assert.match(headers, /^content-disposition:\s*inline/im);
  assert.match(headers, /^content-transfer-encoding:\s*base64/im);
  const logo = readFileSync(new URL("../public/coastal/beachhero-logo.png", import.meta.url));
  assert.ok(Buffer.from(body.split(/\r\n--/)[0].replace(/\s+/g, ""), "base64").equals(logo), "the approved logo, byte for byte");
  assert.deepEqual([...html.matchAll(/\bsrc="([^"]*)"/g)].map((match) => match[1]), ["cid:beachhero-logo@beachhero.app"]);
  assert.ok(!html.includes("/coastal/") && !/\b(?:background|srcset)=/i.test(html), "no remote image");
}
const rows = async () => Number((await fx.operator.query("select count(*) n from better_auth.sign_in_code")).rows[0].n);
const codeForm = (page: Page) => page.getByRole("form", { name: "Check your email" });
/** Types a code and presses Sign in, then waits for the server's answer (an earlier error stays on screen until it comes). */
async function submitCode(page: Page, code: string) {
  await codeForm(page).getByLabel("Login code").fill(code);
  const answered = page.waitForResponse((response) => response.request().method() === "POST");
  await codeForm(page).getByRole("button", { name: "Sign in", exact: true }).click();
  await answered;
}

test("cross-device: the code is typed where it was asked for, the button elsewhere is refused without spending it", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `cross-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const a = await newMobilePage(browser, VIEWPORT);   // the browser that asked
  const b = await newMobilePage(browser, VIEWPORT);   // another device: the phone's mail app
  await a.goto(`${app}/login?next=%2Fupload`);
  await requestLink(a, email);
  const mail = await mailLink(fx.inbox, app, email);
  assertInlineLogo(email);

  // B opens the button: no cookie. It is told where to go, nothing about the token or the address, and the code lives on.
  await redeem(b, mail.link, "/login?next=%2Fupload&error=browser");
  await b.getByRole("alert").filter({ hasText: "This button works only in the browser where you asked for the code, for 5 minutes." }).waitFor();
  const shown = await b.content();
  assert.equal(shown.includes(mail.link.searchParams.get("token")!), false, "the page does not echo the token");
  assert.equal(shown.includes(email), false, "or the address");
  await assertGuest(b);
  // The code is not used by the refused link: A can still type it, in lowercase with a space, as people paste it.
  assert.equal(await rows() >= 1, true);
  await submitCode(a, `${mail.code.slice(0, 4).toLowerCase()} ${mail.code.slice(4)}`);
  await a.waitForURL((url) => url.pathname === "/upload");
  assert.ok((await a.context().cookies()).some((cookie) => cookie.httpOnly && cookie.name.endsWith("session_token")));
  assert.equal((await a.context().cookies()).some((cookie) => cookie.name === "bh-code"), false, "the code cookie is cleared");
  // The same email's button is spent too, in any browser.
  await redeem(b, mail.link, "/login?next=%2Fupload&error=browser");
  await assertGuest(b);
});

test("a wrong code gets one answer, five misses end the code and its link, and the page says what to do", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `wrong-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login?next=%2Fupload`);
  await requestLink(page, email);
  const mail = await mailLink(fx.inbox, app, email);
  const misses = ["AAAAAAAA", "BBBBBBBB", "CCCCCCCC", "DDDDDDDD", "EEEEEEEE"].filter((guess) => guess !== mail.code);
  const wrong = misses[0];

  // Something that cannot be a code is answered the same way, and is not counted as a try.
  for (const junk of ["12", "ABCD-23", "OOOOIIII", "!!!!!!!!"]) {
    await submitCode(page, junk);
    await page.getByRole("alert").filter({ hasText: WRONG }).waitFor();
  }
  // (the shared table may hold other tests' rows; the row for this address is the newest)
  const mine = async () => Number((await fx.operator.query("select attempts from better_auth.sign_in_code order by created_at desc limit 1")).rows[0].attempts);
  assert.equal(await mine(), 0, "malformed input is not a counted try");

  await submitCode(page, wrong);
  const alert = page.getByRole("alert").filter({ hasText: WRONG });
  await alert.waitFor();
  const input = codeForm(page).getByLabel("Login code");
  assert.equal(await input.evaluate((field) => document.activeElement === field), true, "focus is back on the field");
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  assert.match(await input.getAttribute("aria-describedby") ?? "", /code-error/);
  assert.equal(await mine(), 1);
  for (const guess of misses.slice(1, 5)) {
    await submitCode(page, guess);
    await alert.waitFor();
  }
  assert.equal(await fx.operator.query("select count(*)::int n from better_auth.sign_in_code where attempts >= 5").then((r) => r.rows[0].n), 0, "the fifth miss removed the row");
  // Now even the right code is refused, with the same words; the button is dead as well.
  await submitCode(page, mail.code);
  await alert.waitFor();
  assert.match(page.url(), /\/login/);
  await redeem(page, mail.link, "/login?next=%2Fupload&error=link");
  await page.getByRole("alert").filter({ hasText: "This link has expired or was already used." }).waitFor();
  await assertGuest(page);
});

test("after a reload: the pause, the keyboard, repeated errors, resend from the sealed address, and 'different email'", { timeout: 150_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `resend-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login?next=%2Fupload`);
  await requestLink(page, email);
  const first = await mailLink(fx.inbox, app, email);
  const field = codeForm(page).getByLabel("Login code");
  for (const [name, value] of [["autocomplete", "one-time-code"], ["autocapitalize", "characters"], ["spellcheck", "false"]]) {
    assert.equal(await field.getAttribute(name), value, name);
  }
  await assertNoOverflow(page);
  const resend = page.getByRole("button", { name: "Send a new code" });
  assert.equal(await resend.getAttribute("aria-disabled"), "true", "off during the pause, but still focusable");
  await page.getByRole("status").filter({ hasText: /You can ask for a new code in \d+ seconds\./ }).waitFor();
  assert.equal(fx.inbox.to(email).length, 1);

  // A reload comes back to typing the code, from the browser's own cookie. The page no longer knows the address.
  await page.reload();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  assert.equal(await resend.getAttribute("aria-disabled"), "true");
  // Record what live regions say from here on.
  await page.evaluate(() => {
    const log: { role: string; text: string }[] = [];
    (window as unknown as { liveLog: typeof log }).liveLog = log;
    const record = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement;
      const region = element?.closest("[role=status], [role=alert]");
      if (region) log.push({ role: region.getAttribute("role")!, text: region.textContent ?? "" });
    };
    new MutationObserver((changes) => changes.forEach((change) => {
      record(change.target);
      change.addedNodes.forEach((node) => record(node));
    })).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const liveLog = () => page.evaluate(() => (window as unknown as { liveLog: { role: string; text: string }[] }).liveLog);

  // Keyboard: the field, Sign in, Send a new code (focusable even while waiting), then the way out.
  await field.focus();
  for (const name of ["Sign in", "Send a new code", "Use a different email"]) {
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), name);
  }
  // Pressing it during the pause does nothing and keeps focus.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Send a new code");
  assert.equal(fx.inbox.to(email).length, 1);

  // The same wrong code twice is announced twice.
  await submitCode(page, "AAAAAAAA" === first.code ? "BBBBBBBB" : "AAAAAAAA");
  await page.getByRole("alert").filter({ hasText: WRONG }).waitFor();
  await submitCode(page, "AAAAAAAA" === first.code ? "BBBBBBBB" : "AAAAAAAA");
  await page.getByRole("alert").filter({ hasText: WRONG }).waitFor();
  const alerts = (await liveLog()).filter((entry) => entry.role === "alert" && WRONG.test(entry.text));
  assert.ok(new Set(alerts.map((entry) => entry.text)).size >= 1 && alerts.length >= 2, `alerts: ${JSON.stringify(alerts)}`);

  // The pause runs out. The countdown is not read out every second: the status changed at most twice.
  await page.getByRole("status").filter({ hasText: "You can ask for a new code now." }).waitFor({ timeout: 40_000 });
  const statuses = (await liveLog()).filter((entry) => entry.role === "status");
  assert.ok(new Set(statuses.map((entry) => entry.text)).size <= 2, `status changes: ${JSON.stringify([...new Set(statuses.map((entry) => entry.text))])}`);

  // Resend by keyboard after the reload: the address comes from this browser's live code, focus stays, the page
  // says a new code was sent, and the old error goes away.
  await resend.focus();
  await page.keyboard.press("Enter");
  const second = await mailLink(fx.inbox, app, email, first.id);
  assert.notEqual(second.code, first.code);
  await page.getByRole("status").filter({ hasText: "We sent you a new code." }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Send a new code");
  assert.equal(await page.getByRole("alert").filter({ hasText: WRONG }).count(), 0, "the old error is cleared");
  assert.equal(await resend.getAttribute("aria-disabled"), "true", "a new pause");
  await submitCode(page, first.code);
  await page.getByRole("alert").filter({ hasText: WRONG }).waitFor();

  // Back to the address form: the waiting code is dropped with its cookie, and focus is on the address field.
  const before = await rows();
  await page.getByRole("button", { name: "Use a different email" }).click();
  await page.getByRole("form", { name: "Sign in with an email code" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "email");
  assert.equal(await rows(), before - 1);
  assert.equal((await page.context().cookies()).some((cookie) => cookie.name === "bh-code"), false);
  await requestLink(page, email);
  const third = await mailLink(fx.inbox, app, email, second.id);
  await submitCode(page, third.code);
  await page.waitForURL((url) => url.pathname === "/upload");
});

test("focus and messages: a link opened elsewhere, 'forgot password' with no address, and Settings confirmed by code", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  // The message about a link opened in another browser is in the page at load: focus goes to it, so it is read.
  const elsewhere = await newMobilePage(browser, VIEWPORT);
  await elsewhere.goto(`${app}/login?next=%2Fupload&error=browser`);
  await elsewhere.waitForFunction(() => document.activeElement?.getAttribute("role") === "alert");
  assert.match(await elsewhere.evaluate(() => document.activeElement?.textContent ?? ""), /This button works only in the browser where you asked for the code/);

  // "Forgot your password" with no address: one error, next to that button, and focus on the address it needs.
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login`);
  await page.getByText("Use a password", { exact: true }).tap();
  const form = page.getByRole("form", { name: "Sign in with a password" });
  await form.getByLabel("Email", { exact: true }).fill(`nobody-${randomUUID()}@example.test`);
  await form.getByLabel("Password", { exact: true }).fill("not-the-password-0");
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  await form.getByRole("alert").filter({ hasText: "Could not sign in with that email and password." }).waitFor();
  assert.equal(await form.getByLabel("Password", { exact: true }).getAttribute("aria-invalid"), "true");
  await form.getByLabel("Email", { exact: true }).fill("");
  await form.getByRole("button", { name: "Forgot your password? Email me a code" }).tap();
  await form.getByRole("alert").filter({ hasText: "Enter a valid email address." }).waitFor();
  // (Next's own route announcer is also an alert, outside main: count only the page's messages.)
  assert.equal(await page.locator("main").getByRole("alert").count(), 1, "the earlier password error is gone; only one message shows");
  await page.waitForFunction(() => document.activeElement?.closest("form")?.getAttribute("aria-label") === "Sign in with a password" &&
    document.activeElement?.getAttribute("type") === "email");

  // Settings: a password session confirms the email by code; the page says so and focus is on the new password.
  const account = await fx.account("confirm-focus");
  const settings = await fx.signedInPage(browser, account, { viewport: VIEWPORT, locale: "en-US", isMobile: true, hasTouch: true });
  settings.setDefaultTimeout(8_000);
  await settings.goto(`${app}/settings`);
  await settings.getByRole("button", { name: "Email me a code" }).click();
  await settings.getByRole("heading", { name: "Check your email" }).waitFor();
  const mail = await mailLink(fx.inbox, app, account.email);
  await submitCode(settings, mail.code);
  await settings.waitForURL((url) => url.pathname === "/settings" && url.searchParams.get("email") === "confirmed");
  await settings.getByRole("status").filter({ hasText: "Email confirmed. You can set your password now." }).waitFor();
  await settings.waitForFunction(() => document.activeElement?.getAttribute("name") === "password");
  // A save error puts focus on the field it is about (never on the page or the skip link).
  const set = settings.getByRole("form", { name: "Set a password" });
  await set.getByLabel("New password", { exact: true }).fill(`Mismatch-${randomUUID()}`);
  await set.getByLabel("Confirm password", { exact: true }).fill(`Different-${randomUUID()}`);
  await set.getByRole("button", { name: "Enable password sign-in" }).click();
  await set.getByRole("alert").filter({ hasText: "Enter the same password in both fields." }).waitFor();
  await settings.waitForFunction(() => document.activeElement?.getAttribute("name") === "confirm");
  assert.equal(await set.getByLabel("Confirm password", { exact: true }).getAttribute("aria-invalid"), "true");
  await set.getByLabel("New password", { exact: true }).fill("Password12345");
  await set.getByLabel("Confirm password", { exact: true }).fill("Password12345");
  await set.getByRole("button", { name: "Enable password sign-in" }).click();
  await set.getByRole("alert").filter({ hasText: /too easy to guess/ }).waitFor();
  await settings.waitForFunction(() => document.activeElement?.getAttribute("name") === "password");
  assert.equal(await set.getByLabel("New password", { exact: true }).getAttribute("aria-invalid"), "true");
  assert.equal(await settings.getByRole("link", { name: "Skip to content" }).evaluate((link) => link === document.activeElement), false);
});

test("Engineer B's repro: ask, reload, wait out the pause, press 'Send a new code': a second email comes", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `reload-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login`);
  await requestLink(page, email);
  const first = await mailLink(fx.inbox, app, email);
  await page.reload();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  await page.getByRole("status").filter({ hasText: "You can ask for a new code now." }).waitFor({ timeout: 40_000 });
  const intent = async () => (await page.context().cookies(`${app}/auth/callback`)).find((cookie) => cookie.name === "bh-link-intent")?.value;
  const intentBefore = await intent();
  assert.ok(intentBefore);
  await page.getByRole("button", { name: "Send a new code" }).click();
  const second = await mailLink(fx.inbox, app, email, first.id);
  await page.getByRole("status").filter({ hasText: "We sent you a new code." }).waitFor();
  // The button's browser binding is the same after a resend, whatever happened to the mail: a resend that is
  // refused or fails cannot break the button in an email already received.
  assert.equal(await intent(), intentBefore);
  await submitCode(page, second.code);
  await page.waitForURL((url) => url.pathname === "/upload");
});

/** The Set-Cookie headers of one response, with values reduced to their shape and dates left out. */
function cookieShapes(headers: { name: string; value: string }[]) {
  return headers.filter((header) => header.name.toLowerCase() === "set-cookie").map((header) => {
    const [pair, ...attributes] = header.value.split(/;\s*/);
    const [name, ...value] = pair.split("=");
    const shape = value.join("=").replace(/[A-Za-z0-9_-]{43}/g, "X").replace(/\.\d+\./, ".T.");
    return [`${name}=${shape}`, ...attributes.filter((attribute) => !/^expires=/i.test(attribute)).map((item) => item.toLowerCase()).sort()].join("; ");
  }).sort();
}

test("after a reload, 'Send a new code' answers with the same headers whether or not this browser still has a live code", { timeout: 120_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const live = `live-${randomUUID()}@example.test`;
  const gone = `gone-${randomUUID()}@example.test`;
  forget(t, live, gone);
  const browser = await launchTestBrowser(t);
  const pages = { live: await newMobilePage(browser, VIEWPORT), gone: await newMobilePage(browser, VIEWPORT) };
  for (const [name, page] of Object.entries(pages)) {
    await page.goto(`${app}/login?next=%2Fupload`);
    await requestLink(page, name === "live" ? live : gone);
  }
  const goneMail = await mailLink(fx.inbox, app, gone);
  // The second browser's code is ended by five wrong tries: after a reload it has no live code and no address.
  for (let tries = 0; tries < 5; tries++) await submitCode(pages.gone, wrongCode(goneMail.code));
  // And that tab was closed and the page opened again: it holds no address either.
  await pages.gone.evaluate(() => sessionStorage.clear());
  const sent = { live: fx.inbox.to(live).length, gone: fx.inbox.to(gone).length };
  const answers: Record<string, string[]> = {};
  await Promise.all(Object.entries(pages).map(async ([name, page]) => {
    await page.reload();
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    await page.getByRole("status").filter({ hasText: "You can ask for a new code now." }).waitFor({ timeout: 40_000 });
    const answered = page.waitForResponse((response) => response.request().method() === "POST");
    await page.getByRole("button", { name: "Send a new code" }).click();
    answers[name] = cookieShapes(await (await answered).headersArray());
    await page.getByRole("status").filter({ hasText: "We sent you a new code." }).waitFor();
  }));
  assert.ok(answers.live.some((line) => line.startsWith("bh-link-intent=X;")), `the binding is set: ${JSON.stringify(answers.live)}`);
  assert.deepEqual(answers.gone, answers.live, "the same cookies, the same shapes, the same attributes");
  await mailLink(fx.inbox, app, live, String(sent.live - 1));
  assert.equal(fx.inbox.to(gone).length, sent.gone, "and nothing was sent where there was no live code");
});

test("a password sign-in whose account check fails leaves no session cookie, even when the session row cannot be deleted", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const account = await fx.account("faulted-password");
  const password = "faulted sign-in check 7";
  await fx.operator.query(`insert into better_auth.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
    values ($1, $2, 'credential', $2, $3, now(), now())`, [randomUUID(), account.subject, await hashPassword(password)]);
  const setFault = async (scope: Record<string, boolean> | null) => {
    await writeFile(`${fx.faultPath}.next`, JSON.stringify(scope), { mode: 0o600 });
    await rename(`${fx.faultPath}.next`, fx.faultPath);
  };
  const sessions = async () => (await fx.operator.query(`select token from better_auth.session where "userId" = $1`, [account.subject])).rows
    .map((row) => row.token as string);
  const before = await sessions();
  t.after(async () => {
    await setFault(null);
    await fx.operator.query(`delete from better_auth.session where "userId" = $1 and not (token = any($2))`, [account.subject, before]);
  });
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login?next=%2Fsettings`);
  await page.getByText("Use a password", { exact: true }).tap();
  const form = page.getByRole("form", { name: "Sign in with a password" });
  await form.getByLabel("Email", { exact: true }).fill(account.email);
  await form.getByLabel("Password", { exact: true }).fill(password);
  await setFault({ accountCheck: true, sessionDelete: true });
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  await form.getByRole("alert").filter({ hasText: "Could not sign in with that email and password. Use an email code to sign in." }).waitFor();
  await setFault(null);
  const log = await readFile(`${fx.faultPath}.log`, "utf8").catch(() => "");
  assert.match(log, /account-check/, "the account check failed");
  assert.match(log, /session-delete/, "and so did deleting the session");
  assert.equal((await sessions()).length, before.length + 1, "the row Better Auth made is still there");
  assert.equal((await page.context().cookies()).some((cookie) => cookie.name.endsWith("session_token")), false, "but its cookie never reached the browser");
  await assertGuest(page);
});

test("every address looks the same: an unknown one, a known one and one being deleted get one page, one cookie and one pause", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const known = `known-${randomUUID()}@example.test`;
  const unknown = `unknown-${randomUUID()}@example.test`;
  const going = `going-${randomUUID()}@example.test`;
  forget(t, known, going);
  const browser = await launchTestBrowser(t);

  // An account whose deletion has begun: it can receive nothing and sign in to nothing.
  const setup = await newMobilePage(browser, VIEWPORT);
  await setup.goto(`${app}/login`);
  await requestLink(setup, going);
  await redeem(setup, (await mailLink(fx.inbox, app, going)).link, "/upload");
  const { rows: [{ account_id: owner }] } = await fx.operator.query(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = $1`, [going]);
  await fx.operator.query("select public.begin_account_deletion($1)", [owner]);
  assert.equal((await fx.operator.query("select count(*)::int n from public.account_deletions where user_id = $1", [owner])).rows[0].n, 1);
  // A known address: a person who has signed in before.
  const returning = await newMobilePage(browser, VIEWPORT);
  await returning.goto(`${app}/login`);
  await requestLink(returning, known);
  await redeem(returning, (await mailLink(fx.inbox, app, known)).link, "/upload");

  const observed: Record<string, unknown>[] = [];
  const mailBefore = new Map<string, number>();
  for (const email of [known, unknown, going]) {
    mailBefore.set(email, fx.inbox.to(email).length);
    const rowsBefore = await rows();
    const page = await newMobilePage(browser, VIEWPORT);
    await page.goto(`${app}/login?next=%2Fupload`);
    await requestLink(page, email);
    await page.getByRole("status").filter({ hasText: /You can ask for a new code in \d+ seconds\./ }).waitFor();
    const cookie = (await page.context().cookies()).find((item) => item.name === "bh-code");
    assert.ok(cookie, "a code cookie is set whatever the address");
    const shown = await page.locator("main").innerText();
    await page.reload();
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    observed.push({
      text: shown.replaceAll(/\d+ seconds/g, "N seconds").replaceAll(email, "ADDRESS"),
      afterReload: (await page.locator("main").innerText()).replaceAll(/\d+ seconds/g, "N seconds"),
      cookie: { httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite, path: cookie.path,
        life: Math.round((cookie.expires - Date.now() / 1000) / 10), shape: cookie.value.replace(/[A-Za-z0-9_-]{43}/g, "X").replace(/\.\d+\./, ".T.") },
      resendOff: await page.getByRole("button", { name: "Send a new code" }).getAttribute("aria-disabled"),
      newRows: await rows() - rowsBefore,
    });
  }
  const [forKnown, forUnknown, forGoing] = observed;
  assert.deepEqual({ ...forUnknown, newRows: 0 }, { ...forKnown, newRows: 0 }, "unknown looks like known");
  assert.deepEqual({ ...forGoing, newRows: 0 }, { ...forKnown, newRows: 0 }, "an address being deleted looks like a known one");
  assert.equal(forKnown.newRows, 1);
  assert.equal(forUnknown.newRows, 1, "a new address gets a code (it can create an account)");
  assert.equal(forGoing.newRows, 0, "an address being deleted gets no row");
  assert.equal(fx.inbox.to(going).length, mailBefore.get(going), "and no email");
  assert.equal(fx.inbox.to(known).length, mailBefore.get(known)! + 1);
  assert.deepEqual(forKnown.cookie, { httpOnly: true, secure: false, sameSite: "Lax", path: "/login", life: 30, shape: "X.T.X" });
});

test("a sign-in code is no use as a settings code, and a second tab signed in as someone else cannot be switched back", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const owner = await fx.account("code-owner");
  const other = await fx.account("code-other");
  forget(t, `confused-${randomUUID()}@example.test`);
  const browser = await launchTestBrowser(t);

  // Purpose: a code asked for to sign in, offered in Settings with its cookie copied across.
  const stranger = `confused-${randomUUID()}@example.test`;
  forget(t, stranger);
  const guest = await newMobilePage(browser, VIEWPORT);
  await guest.goto(`${app}/login`);
  await requestLink(guest, stranger);
  const signInMail = await mailLink(fx.inbox, app, stranger);
  const copied = (await guest.context().cookies()).find((cookie) => cookie.name === "bh-code")!;
  const context = await fx.signedInContext(browser, owner, { viewport: VIEWPORT, locale: "en-US", isMobile: true, hasTouch: true });
  t.after(() => context.close());
  await context.addCookies([{ name: "bh-code-settings", value: copied.value, url: `${app}/settings` }]);
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${app}/settings`);
  await tab.getByRole("heading", { name: "Check your email" }).waitFor();
  await submitCode(tab, signInMail.code);
  await tab.getByRole("alert").filter({ hasText: WRONG }).waitFor();
  assert.equal(accountFor(stranger), "", "no account was made for the address in the other code");
  assert.equal((await fx.operator.query(`select count(*)::int n from better_auth.session where "userId" = $1`, [other.subject])).rows[0].n, 1);

  // Session switch: a settings code is asked for as the owner, then the browser is signed in as someone else.
  await context.clearCookies({ name: "bh-code-settings" });
  await tab.goto(`${app}/settings`);
  await tab.getByRole("button", { name: "Email me a code" }).click();
  await tab.getByRole("heading", { name: "Check your email" }).waitFor();
  const settingsMail = await mailLink(fx.inbox, app, owner.email);
  const sessionsOfOwner = async () => (await fx.operator.query(`select count(*)::int n from better_auth.session where "userId" = $1`, [owner.subject])).rows[0].n;
  const before = await sessionsOfOwner();
  await context.addCookies(fx.cookies(other));   // a second tab's sign-in as another account replaces the session
  await submitCode(tab, settingsMail.code);
  await tab.getByRole("alert").filter({ hasText: WRONG }).waitFor();
  assert.equal(await sessionsOfOwner(), before, "no session was made for the owner");
  // Still the other account: the settings page is theirs.
  await tab.goto(`${app}/settings`);
  await tab.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  assert.equal(await tab.getByRole("form", { name: "Set a password" }).count(), 0, "the settings proof was not granted");
  // The emailed button behaves the same way for the wrong person, and the browser's own session is kept: the
  // refusal comes before any session is made, so the other account is still signed in afterwards.
  const own = async () => (await context.cookies()).find((cookie) => cookie.name.endsWith("session_token"))?.value;
  const ownBefore = await own();
  assert.ok(ownBefore);
  await redeem(tab, settingsMail.link, "/login?next=%2Fsettings&error=link");
  assert.equal(await own(), ownBefore, "the session cookie is untouched");
  assert.equal(await sessionsOfOwner(), before, "and no session was made for the owner");
  await tab.goto(`${app}/settings`);
  await tab.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  assert.equal(new URL(tab.url()).pathname, "/settings", "still signed in as the other account");
  assert.equal((await fx.operator.query(`select count(*)::int n from better_auth.session where "userId" = $1`, [other.subject])).rows[0].n, 1);
});

test("a password stays available as the second way in: passwords from before the new rule keep working", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const account = await fx.account("old-password");
  const legacy = "abcd1234";   // eight characters, from before new passwords had to be twelve
  await fx.operator.query(`insert into better_auth.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
    values ($1, $2, 'credential', $2, $3, now(), now())`, [randomUUID(), account.subject, await hashPassword(legacy)]);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login?next=%2Fsettings`);
  // The email code is the first thing on the page; the password is one tap below it.
  await page.getByRole("form", { name: "Sign in with an email code" }).waitFor();
  await page.getByText("Use a password", { exact: true }).tap();
  const form = page.getByRole("form", { name: "Sign in with a password" });
  await form.getByLabel("Email", { exact: true }).fill(account.email);
  await form.getByLabel("Password", { exact: true }).fill("not-the-password-0");
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  await form.getByRole("alert").filter({ hasText: "Could not sign in with that email and password. Use an email code to sign in." }).waitFor();
  await form.getByLabel("Password", { exact: true }).fill(legacy);
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  await page.waitForURL((url) => url.pathname === "/settings");
  // Signed in by password, the mailbox is not confirmed yet: changing the password asks for a code first.
  await page.getByRole("button", { name: "Email me a code" }).waitFor();
  assert.equal(await page.getByRole("form", { name: "Set a password" }).count(), 0);
});

test("a right password for a sign-in with no active BeachHero account behind it leaves no session, in the database or the browser", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `orphan-${randomUUID()}@example.test`;
  const password = "orphan sign-in check 7";
  const subject = randomUUID();
  await fx.operator.query(`insert into better_auth."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    values ($1, '', $2, true, now(), now())`, [subject, email]);
  await fx.operator.query(`insert into better_auth.account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
    values ($1, $2, 'credential', $2, $3, now(), now())`, [randomUUID(), subject, await hashPassword(password)]);
  t.after(async () => {
    await fx.operator.query(`delete from better_auth.session where "userId" = $1`, [subject]);
    await fx.operator.query(`delete from better_auth.account where "userId" = $1`, [subject]);
    await fx.operator.query(`delete from better_auth."user" where id = $1`, [subject]);
  });
  assert.equal(accountFor(email), "", "Better Auth knows the address, BeachHero has no account for it");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login?next=%2Fsettings`);
  await page.getByText("Use a password", { exact: true }).tap();
  const form = page.getByRole("form", { name: "Sign in with a password" });
  await form.getByLabel("Email", { exact: true }).fill(email);
  await form.getByLabel("Password", { exact: true }).fill(password);
  await form.getByRole("button", { name: "Sign in", exact: true }).tap();
  await form.getByRole("alert").filter({ hasText: "Could not sign in with that email and password. Use an email code to sign in." }).waitFor();
  assert.equal((await fx.operator.query(`select count(*)::int n from better_auth.session where "userId" = $1`, [subject])).rows[0].n, 0,
    "the session Better Auth made is gone");
  assert.equal((await page.context().cookies()).some((cookie) => cookie.name.endsWith("session_token")), false, "and so is its cookie");
  await assertGuest(page);
});

test("forgot your password: the same code, and it lands on Settings where the new password is set", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const account = await fx.account("forgot");
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login`);
  await page.getByText("Use a password", { exact: true }).tap();
  const form = page.getByRole("form", { name: "Sign in with a password" });
  await form.getByLabel("Email", { exact: true }).fill(account.email);
  await form.getByRole("button", { name: "Forgot your password? Email me a code" }).tap();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  const mail = await mailLink(fx.inbox, app, account.email);
  await typeCode(page, mail.code, "/settings");
  const set = page.getByRole("form", { name: "Set a password" });
  await set.waitFor();
  const password = `Forgotten-${randomUUID()}`;
  await set.getByLabel("New password", { exact: true }).fill(password);
  await set.getByLabel("Confirm password", { exact: true }).fill(password);
  await set.getByRole("button", { name: "Enable password sign-in" }).tap();
  await page.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();
});

test("a reload during 'forgot your password' keeps Settings as the destination, for the typed code and for a resend's button", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const forgot = async (label: string) => {
    const account = await fx.account(label);
    const page = await newMobilePage(browser, VIEWPORT);
    await page.goto(`${app}/login`);
    await page.getByText("Use a password", { exact: true }).tap();
    await page.getByRole("form", { name: "Sign in with a password" }).getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByRole("button", { name: "Forgot your password? Email me a code" }).tap();
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    const mail = await mailLink(fx.inbox, app, account.email);
    await page.waitForURL((url) => url.searchParams.get("next") === "/settings");
    await page.reload();
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    return { account, page, mail };
  };
  // The code typed after the reload.
  const typed = await forgot("forgot-reload-typed");
  await typeCode(typed.page, typed.mail.code, "/settings");
  await typed.page.getByRole("form", { name: "Set a password" }).waitFor();
  // A new code asked for after the reload: its button lands on Settings too.
  const resent = await forgot("forgot-reload-resend");
  await resent.page.getByRole("status").filter({ hasText: "You can ask for a new code now." }).waitFor({ timeout: 40_000 });
  await resent.page.getByRole("button", { name: "Send a new code" }).click();
  const second = await mailLink(fx.inbox, app, resent.account.email, resent.mail.id);
  await redeem(resent.page, second.link, "/settings");
  await resent.page.getByRole("form", { name: "Set a password" }).waitFor();
});

test("the first email was lost (no code row), the page was reloaded: 'Send a new code' still reaches the address typed in this tab", { timeout: 90_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `lost-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login?next=%2Fupload`);
  await requestLink(page, email);
  const first = await mailLink(fx.inbox, app, email);
  // What the tab keeps: the address typed, for as long as the code (five minutes from the request), nothing else.
  const kept = JSON.parse(await page.evaluate(() => sessionStorage.getItem("bh-code-address") ?? "null"));
  assert.deepEqual(Object.keys(kept).sort(), ["email", "until"]);
  assert.equal(kept.email, email);
  assert.ok(kept.until - Date.now() <= 300_000 && kept.until - Date.now() > 240_000, `kept for ${kept.until - Date.now()} ms`);
  // As if the email had failed: the send is taken back and no row is left for this browser.
  await fx.operator.query("delete from better_auth.sign_in_code where id = (select id from better_auth.sign_in_code order by created_at desc limit 1)");
  await page.reload();
  await page.getByRole("heading", { name: "Check your email" }).waitFor();
  await page.getByRole("status").filter({ hasText: "You can ask for a new code now." }).waitFor({ timeout: 40_000 });
  await page.getByRole("button", { name: "Send a new code" }).click();
  const second = await mailLink(fx.inbox, app, email, first.id);
  await submitCode(page, second.code);
  await page.waitForURL((url) => url.pathname === "/upload");
  assert.equal(await page.evaluate(() => sessionStorage.length), 0, "nothing is left in the tab once no code is awaited");

  // A kept address that has run out is not used, and is removed.
  const late = await newMobilePage(browser, VIEWPORT);
  await late.goto(`${app}/login?next=%2Fupload`);
  await requestLink(late, `late-${randomUUID()}@example.test`);
  await late.evaluate(() => {
    const entry = JSON.parse(sessionStorage.getItem("bh-code-address")!);
    sessionStorage.setItem("bh-code-address", JSON.stringify({ ...entry, until: Date.now() - 1 }));
  });
  await late.reload();
  await late.getByRole("heading", { name: "Check your email" }).waitFor();
  assert.equal(await late.locator("input[type=hidden][name=email]").count(), 0, "no address on the page");
  assert.equal(await late.evaluate(() => sessionStorage.getItem("bh-code-address")), null);
});

test("Spanish: the code step, its labels and its answers are in es-CR", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const email = `es-${randomUUID()}@example.test`;
  forget(t, email);
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, VIEWPORT);
  await page.goto(`${app}/login?next=%2Fupload`);
  await page.getByRole("button", { name: "Español" }).click();
  const form = page.getByRole("form", { name: "Iniciar sesión con un código por correo" });
  await form.getByLabel("Correo electrónico").fill(email);
  await form.getByRole("button", { name: "Continuar con el correo" }).click();
  await page.getByRole("heading", { name: "Revise su correo" }).waitFor();
  const mail = await mailLink(fx.inbox, app, email);
  assert.equal(mail.subject, "Su código para ingresar a BeachHero");
  assertInlineLogo(email);
  await page.getByLabel("Código para ingresar").fill("AAAAAAAA");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Ese código no funcionó." }).waitFor();
  await assertNoOverflow(page);
  await page.getByLabel("Código para ingresar").fill(mail.code);
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/upload");
});
