// Rehearses real-mail sign-in end to end with nothing real in it: a throw-away TLS
// SMTP server stands in for the provider, the addresses are made up, and the
// preview is the normal launcher in smtp mode on a disposable stack.
//
//   node --experimental-strip-types scripts/real-mail-rehearsal.mts APP_PORT SUPABASE_PORT_BASE
//
// Prints one line per step, never an address, password or link. It is a rehearsal
// for the operator, not part of `npm test` or `--checks`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { startSyntheticSmtp } from "./lib/synthetic-smtp.mts";

const [appPort, supabaseBase] = process.argv.slice(2);
assert.ok(appPort && supabaseBase, "Usage: real-mail-rehearsal.mts APP_PORT SUPABASE_PORT_BASE");
const web = fileURLToPath(new URL("../", import.meta.url));
const random = () => randomBytes(6).toString("hex");
const user = `rehearsal-${random()}`, pass = `pw-${randomBytes(12).toString("hex")}`;
const sender = `signin@rehearsal-${random()}.invalid`;
const approved = `visitor-${random()}@rehearsal.invalid`;
const stranger = `stranger-${random()}@rehearsal.invalid`;
const steps: string[] = [];
const step = (line: string) => { steps.push(line); console.log(`PASS ${line}`); };

const smtp = await startSyntheticSmtp({ mode: "starttls", user, pass }); // any port but 465 must upgrade with STARTTLS
const lines: string[] = [];
const launcher = spawn(process.execPath, ["--experimental-strip-types", "scripts/launch-better-auth-preview.mts", appPort, supabaseBase], {
  cwd: web,
  env: {
    HOME: process.env.HOME, PATH: process.env.PATH,
    BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: "127.0.0.1", BEACHHERO_SMTP_PORT: String(smtp.port),
    BEACHHERO_SMTP_USER: user, BEACHHERO_SMTP_PASS: pass, BEACHHERO_MAIL_FROM: sender,
    BEACHHERO_MAIL_ALLOWED_RECIPIENTS: approved, BEACHHERO_SMTP_CA_FILE: smtp.caFile,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const launcherExit = new Promise<number | null>((resolve) => launcher.once("exit", (code) => resolve(code)));
let origin = "";
let browser: Browser | undefined;
let phase = "start preview";
for (const stream of [launcher.stdout, launcher.stderr]) {
  createInterface({ input: stream }).on("line", (line) => {
    lines.push(line);
    const found = /^Preview (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
    if (found) origin = found[1]!;
  });
}

async function stopEverything(code: number) {
  launcher.kill("SIGINT");
  const timer = setTimeout(() => launcher.kill("SIGKILL"), 240_000);
  const exit = await launcherExit;
  clearTimeout(timer);
  await browser?.close();
  await smtp.close();
  console.log(`Launcher stopped with exit code ${exit}`);
  process.exit(code === 0 && exit === 0 ? 0 : 1);
}

try {
  for (let waited = 0; !origin; waited++) {
    assert.ok(launcher.exitCode === null, `The launcher stopped early:\n${lines.slice(-12).join("\n")}`);
    assert.ok(waited < 1800, "The preview did not start within 15 minutes");
    await delay(500);
  }
  assert.ok(lines.some((line) => /^Real mail: smtp mode, 1 approved recipient$/.test(line)), "Launcher did not announce smtp mode");
  step("Preview started in smtp mode with one approved recipient");

  phase = "open Chromium";
  const rehearsalBrowser = await chromium.launch({ channel: "chromium", args: ["--lang=en-US"],
    env: { HOME: process.env.HOME, PATH: process.env.PATH } });
  browser = rehearsalBrowser;
  const fresh = async (): Promise<[BrowserContext, Page]> => {
    const context = await rehearsalBrowser.newContext({ viewport: { width: 1000, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    return [context, page];
  };
  const form = (page: Page) => page.locator("form:has(input[name=email])").first();
  const request = async (page: Page, address: string, spanish = false) => {
    await page.goto(`${origin}/login`);
    const language = page.getByRole("button", { name: spanish ? "Español" : "English", exact: true });
    await language.click();
    await page.waitForFunction((lang) => document.documentElement.lang === lang, spanish ? "es-CR" : "en");
    await form(page).locator("input[name=email]").fill(address);
    await form(page).locator("button[type=submit]").click();
    const notice = form(page).getByRole("status");
    await notice.waitFor();
    return (await notice.textContent())!;
  };
  const inbox = async (address: string, seen: number, wait = 15_000) => {
    for (let waited = 0; waited < wait; waited += 250) {
      const found = smtp.messages.slice(seen).find((message) => message.to.includes(address));
      if (found) return found;
      await delay(250);
    }
    return undefined;
  };
  const signedIn = (page: Page) => page.getByRole("button", { name: /^(Sign out|Cerrar sesión)$/ }).first().waitFor();
  const guest = (page: Page) => page.getByRole("link", { name: /^(Sign in|Ingresar)$/ }).first().waitFor();

  // 1. English: delivery, content, same-browser sign-in, sign out.
  phase = "English delivery and sign-in";
  const [context, page] = await fresh();
  let seen = smtp.messages.length;
  const englishNotice = await request(page, approved);
  assert.ok(/^Check your email for a sign-in link\./.test(englishNotice), "English sign-in notice is missing");
  let mail = await inbox(approved, seen);
  assert.ok(mail, "No English email arrived");
  assert.ok(mail.from === sender, "SMTP envelope sender is incorrect");
  assert.ok(mail.subject === "Your BeachHero sign-in link", "English email subject is missing");
  const link = (text: string) => /https?:\/\/\S+\/auth\/callback\?\S+/.exec(text)?.[0];
  const textLink = link(mail.text)!;
  assert.ok(textLink?.startsWith(`${origin}/auth/callback?`), "Text link has the wrong origin");
  const anchor = /href="([^"]+)"/.exec(mail.html)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(anchor === textLink, "Text and HTML links differ");
  assert.ok(!/<img|tracking|pixel/i.test(mail.html), "Email HTML contains images or tracking");
  step("English email delivered over TLS with matching text and HTML links, no images");
  await page.goto(textLink);
  await signedIn(page);
  step("English link signed in the requesting browser");
  await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
  await guest(page);
  step("Signed out");

  // 2. Spanish: link is refused in another browser, works in the requesting one.
  phase = "Spanish delivery and browser binding";
  seen = smtp.messages.length;
  const spanishNotice = await request(page, approved, true);
  assert.ok(/^Revise su correo/.test(spanishNotice), "Spanish sign-in notice is missing");
  mail = await inbox(approved, seen);
  assert.ok(mail, "No Spanish email arrived");
  assert.ok(mail.subject === "Su enlace para ingresar a BeachHero", "Spanish email subject is missing");
  assert.ok(mail.text.includes("Abra este enlace"), "Spanish plain-text introduction is missing");
  assert.ok(mail.html.includes("Abra este enlace"), "Spanish HTML introduction is missing");
  step("Spanish email delivered with Spanish subject, text and HTML");
  const [otherContext, otherPage] = await fresh();
  const spanishLink = link(mail.text);
  assert.ok(spanishLink?.startsWith(`${origin}/auth/callback?`), "Spanish link has the wrong origin");
  await otherPage.goto(spanishLink!);
  await otherPage.getByText("This sign-in link is expired or invalid. Request a new link and open it in this browser.", { exact: true }).waitFor();
  assert.equal(await otherPage.getByRole("button", { name: /^(Sign out|Cerrar sesión)$/ }).count(), 0, "A different browser was signed in");
  await otherContext.close();
  step("The link did not sign in a different browser");
  await page.goto(spanishLink!);
  await signedIn(page);
  step("Spanish link signed in the requesting browser");
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).first().click();
  await guest(page);
  seen = smtp.messages.length;
  await request(page, approved);
  mail = await inbox(approved, seen);
  assert.ok(mail, "No repeat email arrived");
  await page.goto(link(mail.text)!);
  await signedIn(page);
  await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
  await guest(page);
  step("Sign out and repeat worked");

  // 3. An address that is not approved: nothing sent, the same notice.
  seen = smtp.messages.length;
  phase = "unapproved address";
  const connections = smtp.connections;
  const strangerNotice = await request(page, stranger);
  assert.ok(strangerNotice === englishNotice, "The notice differs for an address that is not approved");
  assert.equal(smtp.connections, connections, "The provider was contacted for an unapproved address");
  assert.equal(smtp.messages.length, seen, "An unapproved address received email");
  step("An unapproved address got no email and the identical notice");

  // 4. The provider rejects the password: neutral notice, nothing sent, a category in the log.
  phase = "SMTP authentication failure";
  const authFailures = smtp.authFailures;
  smtp.setPassword(`changed-${random()}`);
  seen = smtp.messages.length;
  const failedNotice = await request(page, approved);
  assert.ok(failedNotice === englishNotice, "The notice reveals the provider failure");
  assert.equal(smtp.messages.length, seen, "Email was sent with a wrong password");
  assert.ok(smtp.authFailures > authFailures, "The provider did not reject the login");
  for (let waited = 0; waited < 10_000 && !lines.includes("[mail] sign-in email not sent: auth"); waited += 250) await delay(250);
  assert.ok(lines.includes("[mail] sign-in email not sent: auth"), "The log has no auth category");
  step("A wrong provider password gave the neutral notice and the log category auth");

  // 5. Nothing secret reached the launcher's output, and TLS was never skipped.
  phase = "TLS and output isolation";
  const output = lines.join("\n");
  for (const secret of [pass, user, approved, stranger, sender, "/auth/callback?"]) {
    assert.ok(!output.includes(secret), "The launcher output holds something private");
  }
  assert.equal(smtp.plaintextAttempts, 0, "The app tried plain text");
  step(`Launcher output holds no password, user, address or link (${lines.filter((line) => line.startsWith("[mail]")).length} mail log lines)`);
  await context.close();
  console.log(`\nRehearsal passed: ${steps.length} steps`);
  await stopEverything(0);
} catch (error) {
  // Playwright may include callback URLs in navigation failures.
  console.error(`FAIL ${phase}: ${error instanceof assert.AssertionError ? error.message : "a browser or rehearsal step failed"}`);
  // The launcher already masks what it prints, and only mail categories pass its filter.
  for (const line of lines.filter((entry) => entry.startsWith("[mail]"))) console.error(line);
  console.error(`Provider saw ${smtp.messages.length} message(s), ${smtp.authFailures} failed login(s), ${smtp.plaintextAttempts} plain-text attempt(s)`);
  await stopEverything(1);
}
