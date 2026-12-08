import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { mailLink, redeem, requestLink, typeCode } from "./lib/browser-email-auth.mts";
import { startApp } from "./lib/stack.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";

let fx: BrowserStack;
let browser: Browser;
const callbackPath = "/auth/callback/google";
const clientId = "beachhero-test.apps.googleusercontent.com";
const device = { viewport: { width: 390, height: 844 }, hasTouch: true };
const newIdentity = { subject: "synthetic-first-person", email: "first-google@gmail.com" };
type Identity = { subject: string; email: string; verified?: boolean; audience?: string; hd?: string };
type Outcome = "approve" | "cancel" | "wrong-nonce" | "wrong-state";

before(async (t) => {
  const preload = new URL("./lib/fixture-google-auth.mjs", import.meta.url);
  fx = await startBrowserStack({ extraEnv: {
    NODE_OPTIONS: `--import=${preload.href}`,
    BEACHHERO_GOOGLE_CLIENT_ID: clientId,
    BEACHHERO_GOOGLE_CLIENT_SECRET: "isolated-test-secret",
  } });
  browser = await launchTestBrowser(t);
});
after(async () => {
  await browser?.close();
  await fx?.stop();
});

function accountFor(email: string) {
  return fx.sql(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = :'email'`, { email });
}

function googleOwner(subject: string) {
  return fx.sql(`select u.email from better_auth.account a join better_auth."user" u on u.id = a."userId"
    where a."providerId" = 'google' and a."accountId" = :'subject'`, { subject });
}

async function continueWithGoogle(page: Page, identity: Identity, next: string, outcome: Outcome = "approve") {
  const login = new URL("/login", fx.origin);
  login.searchParams.set("next", next);
  await page.goto(login.href);
  let callback: URL | undefined;
  // Intercept the app's first redirect before the browser can reach the real provider.
  await page.route(`${fx.origin}/auth/google?**`, async (route) => {
    const start = await route.fetch({ maxRedirects: 0 });
    assert.equal(start.status(), 303);
    const auth = new URL(start.headers().location);
    assert.equal(auth.origin + auth.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(auth.searchParams.get("client_id"), clientId);
    assert.equal(auth.searchParams.get("scope"), "openid email");
    assert.equal(auth.searchParams.get("response_type"), "code");
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    assert.ok(!auth.searchParams.has("login_hint"));
    const expectedCallback = new URL(auth.searchParams.get("redirect_uri")!);
    assert.equal(expectedCallback.href, new URL(callbackPath, fx.origin).href);
    callback = expectedCallback;
    const state = auth.searchParams.get("state")!;
    callback.searchParams.set("state", outcome === "wrong-state" ? "x".repeat(43) : state);
    if (outcome === "cancel") callback.searchParams.set("error", "access_denied");
    else callback.searchParams.set("code", Buffer.from(JSON.stringify({
      ...identity,
      nonce: outcome === "wrong-nonce" ? "unrelated" : auth.searchParams.get("nonce"),
      challenge: auth.searchParams.get("code_challenge"),
    })).toString("base64url"));
    await route.fulfill({
      response: start,
      headers: { ...start.headers(), location: callback.href },
    });
  }, { times: 1 });
  const arrival = page.waitForResponse((response) => new URL(response.url()).pathname === callbackPath, { timeout: 8_000 });
  await page.getByRole("button", { name: /^(Continue with Google|Continuar con Google)$/ }).tap();
  const result = await arrival;
  assert.equal(result.status(), 303);
  assert.equal(result.headers()["cache-control"], "no-store");
  assert.equal(result.headers()["referrer-policy"], "no-referrer");
  await page.waitForURL(new URL(result.headers().location, fx.origin).href, { timeout: 8_000 });
  return { callback: callback!, location: new URL(result.headers().location, fx.origin) };
}

test("Google signs up, signs out and signs back into the same BeachHero account", async (t) => {
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  const next = "/settings";
  const first = await continueWithGoogle(page, newIdentity, next);
  assert.equal(first.location.pathname, next);
  const account = accountFor(newIdentity.email);
  assert.match(account, /^[0-9a-f-]{36}$/);
  assert.equal(googleOwner(newIdentity.subject), newIdentity.email);
  assert.equal(fx.sql("select count(*) from better_auth.settings_proof", {}), "0");
  assert.equal(fx.sql(`select count(*) from better_auth.account where "providerId"='google'
     and ("accessToken" is not null or "refreshToken" is not null or "idToken" is not null)`, {}), "0");
  assert.equal((await page.context().cookies()).some((cookie) => cookie.name === "bh-settings-proof" && !!cookie.value), false);

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL(fx.origin + "/");
  await page.goto(first.callback.href);
  assert.equal(new URL(page.url()).pathname, "/login");
  assert.equal(new URL(page.url()).searchParams.get("error"), "google");

  const signIn = await continueWithGoogle(page, newIdentity, "/upload");
  assert.equal(signIn.location.pathname, "/upload");
  assert.equal(accountFor(newIdentity.email), account);
  assert.equal(fx.sql("select count(*) from better_auth.account where \"providerId\"='google'", {}), "1");
});

test("a verified Google mailbox keeps an existing BeachHero account", async (t) => {
  const identity = { subject: "synthetic-existing-person", email: "existing-google@example.test", hd: "example.test" };
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  await page.goto(fx.origin + "/login");
  await requestLink(page, identity.email);
  const message = await mailLink(fx.inbox, fx.origin, identity.email);
  await typeCode(page, message.code, "/upload");
  const original = accountFor(identity.email);
  assert.match(original, /^[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL(fx.origin + "/");
  const { location } = await continueWithGoogle(page, identity, "/upload");
  assert.equal(location.pathname, "/upload");
  assert.equal(accountFor(identity.email), original);
  assert.equal(googleOwner(identity.subject), identity.email);
});

test("a third-party address must complete BeachHero email verification before Google becomes a way in", async (t) => {
  const identity = { subject: "synthetic-nongoogle-person", email: "third-party@example.test" };
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  const { location } = await continueWithGoogle(page, identity, "/settings");
  assert.equal(location.searchParams.get("error"), "google-verify-email");
  assert.equal(await page.getByLabel("Email", { exact: true }).first().inputValue(), identity.email);
  assert.equal(googleOwner(identity.subject), "");
  assert.equal(accountFor(identity.email), "");
  assert.equal(fx.inbox.to(identity.email).length, 0);

  await requestLink(page, identity.email);
  const message = await mailLink(fx.inbox, fx.origin, identity.email);
  await typeCode(page, message.code, "/settings");
  const account = accountFor(identity.email);
  assert.match(account, /^[0-9a-f-]{36}$/);
  assert.equal(googleOwner(identity.subject), identity.email);

  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL(fx.origin + "/");
  const returning = await continueWithGoogle(page, identity, "/upload");
  assert.equal(returning.location.pathname, "/upload");
  assert.equal(accountFor(identity.email), account);
});

test("the email link can finish connecting a Google account as well", async (t) => {
  const identity = { subject: "synthetic-email-link-person", email: "third-party-link@example.test" };
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  await continueWithGoogle(page, identity, "/upload");
  await requestLink(page, identity.email);
  const message = await mailLink(fx.inbox, fx.origin, identity.email);
  await redeem(page, message.link, "/upload");
  assert.equal(googleOwner(identity.subject), identity.email);
  assert.match(accountFor(identity.email), /^[0-9a-f-]{36}$/);
});

test("cancelled Google sign-in returns to the Spanish sign-in page and preserves the destination", async (t) => {
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  await page.context().addCookies([{ name: "bh-locale", value: "es-CR", url: fx.origin }]);
  const next = "/upload?beach=pavones";
  const { location } = await continueWithGoogle(page, newIdentity, next, "cancel");
  assert.equal(location.searchParams.get("error"), "google-cancelled");
  assert.equal(location.searchParams.get("next"), next);
  await page.getByText(/Se canceló el inicio de sesión con Google/).waitFor();
});

test("invalid Google claims and invalid sign-in context leave the visitor signed out", async (t) => {
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  const email = "unverified-google@gmail.com";
  for (const [identity, outcome] of [
    [{ email, subject: "bad-verification", verified: false }, "approve"],
    [{ email, subject: "bad-audience", audience: "other.web.client" }, "approve"],
    [{ email, subject: "bad-nonce" }, "wrong-nonce"],
    [{ email, subject: "bad-state" }, "wrong-state"],
  ] as const) {
    const { location } = await continueWithGoogle(page, identity, "/upload", outcome);
    assert.equal(location.searchParams.get("error"), "google");
    assert.equal(accountFor(email), "");
  }
});

test("a Google binding cannot be moved to another email or copied onto a new Google identity", async (t) => {
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  for (const identity of [
    { ...newIdentity, email: "new-google-email@gmail.com" },
    { ...newIdentity, subject: "new-subject-for-old-email" },
  ]) {
    const { location } = await continueWithGoogle(page, identity, "/upload");
    assert.equal(location.searchParams.get("error"), "google");
  }
  assert.equal(googleOwner("new-subject-for-old-email"), "");
  assert.equal(accountFor("new-google-email@gmail.com"), "");
});

test("Google stays off if the web client is unconfigured", async (t) => {
  const app = await startApp(fx.stack);
  t.after(() => app.stop());
  const page = await browser.newPage(device);
  t.after(() => page.context().close());
  await page.goto(app.origin + "/login");
  assert.equal(await page.getByRole("button", { name: "Continue with Google" }).count(), 0);
  await page.getByRole("button", { name: "Continue with email" }).waitFor();
});
