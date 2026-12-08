// HERO-30: a sign-in that ends after the file is sent and before Publish. The owner is told under Publish to sign in
// again (in a new tab, so this page keeps the chosen file and details), and Try again then publishes that same private
// draft once. Real connection and server failures keep their own retry message, and a guest opening Upload is still
// sent to sign-in with Upload as the return page. Synthetic accounts and the local fixture inbox only.
import assert from "node:assert/strict";
import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import type { BrowserContext, Page } from "playwright";
import { mailLink } from "./lib/browser-email-auth.mts";
import { startBrowserStack, type Account, type BrowserStack } from "./lib/browser-stack.mts";
import { launchTestBrowser } from "./lib/browser-harness.mts";
import { translations } from "../src/lib/i18n/messages.ts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
type Locale = "en" | "es-CR";
type Tr = ReturnType<typeof translations>;
// "cleared": the browser no longer sends a session cookie. "revoked": it still sends one the server no longer knows.
type Ending = "cleared" | "revoked";
// What happens to the Publish request itself: nothing, no connection, or a server that answers 503.
type Fault = "none" | "network" | "busy";

const sessionEnds = async (context: BrowserContext, owner: Account, ending: Ending) => {
  if (ending === "cleared") await context.clearCookies({ name: /session_token/ });
  else await fx.operator.query(`delete from better_auth.session where "userId" = $1`, [owner.subject]);
};

/** Signs in on the sign-in page with an emailed code from the local fixture inbox, as the owner would. */
async function signInWithCode(tab: Page, tr: Tr, email: string) {
  const form = tab.getByRole("form", { name: tr("emailSignIn") });
  await form.getByLabel(tr("email"), { exact: true }).fill(email);
  await form.getByRole("button", { name: tr("continueWithEmail") }).click();
  const { code } = await mailLink(fx.inbox, fx.origin, email);
  const codeForm = tab.getByRole("form", { name: tr("codeHeading") });
  await codeForm.getByLabel(tr("codeLabel")).fill(code);
  await codeForm.getByRole("button", { name: tr("codeSubmit"), exact: true }).click();
  await tab.waitForURL((url) => url.pathname === "/upload");
}

async function openUpload(context: BrowserContext, locale: Locale, tr: Tr) {
  await context.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  assert.equal((await page.goto(fx.origin + "/upload", { waitUntil: "networkidle" }))?.status(), 200);
  const input = page.getByLabel(tr("fileLabel"), { exact: true });
  await input.setInputFiles(PHOTO);
  await page.getByRole("combobox", { name: tr("beach"), exact: true }).selectOption("pavones");
  const caption = page.getByLabel(tr("optionalCaption"), { exact: true });
  await caption.fill("Session retry " + locale);
  return { page, input, caption, submit: page.locator("form:has(input[name=file]) button[type=submit]"),
    status: page.locator("#upload-status[role=status]") };
}

const ownerRows = async (owner: Account) => (await fx.operator.query(
  "select id, status, caption from public.media where owner_id = $1 and caption like 'Session retry%' order by created_at", [owner.id])).rows;

test("HERO-30: a sign-in that ends before Publish asks the owner to sign in again, and Try again publishes the same draft once", { timeout: 300_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  const cases: { locale: Locale; ending: Ending; touch: boolean }[] = [
    { locale: "en", ending: "cleared", touch: true }, { locale: "en", ending: "revoked", touch: false },
    { locale: "es-CR", ending: "cleared", touch: false }, { locale: "es-CR", ending: "revoked", touch: true },
  ];
  for (const { locale, ending, touch } of cases) {
    await t.test(`${locale}, session ${ending}, ${touch ? "touch" : "keyboard"}`, async () => {
      const tr = translations(locale);
      const owner = await fx.account("hero30-owner");
      t.after(() => fx.cleanup(owner));
      // A prior capture makes a second upload eligible under the normal first-capture rules.
      await fx.published(owner, { caption: "Earlier capture" });
      const context = await fx.signedInContext(browser, owner, touch
        ? { viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 820 } });
      try {
        const puts: { id: string; status: number }[] = [];
        let posts = 0;
        await context.route("**/*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== fx.origin) return route.abort();
          if (request.method() === "POST" && url.pathname === "/upload") posts++;
          const upload = /^\/api\/upload\/([^/]+)$/.exec(url.pathname);
          if (request.method() !== "PUT" || !upload) return route.continue();
          const response = await route.fetch({ maxRedirects: 0 });
          puts.push({ id: upload[1], status: response.status() });
          // The file is in; the sign-in ends before the Publish request leaves the browser.
          if (puts.length === 1 && response.status() === 204) await sessionEnds(context, owner, ending);
          await route.fulfill({ response });
        });
        const { page, input, caption, submit, status } = await openUpload(context, locale, tr);
        if (touch) await submit.tap();
        else { await submit.focus(); await page.keyboard.press("Enter"); }

        const guidance = status.locator("p.error");
        await guidance.waitFor().catch(async (error) => {
          throw new Error(`No message under Publish: page ${page.url()}, status "${await status.innerText().catch(() => "gone")}"`, { cause: error });
        });
        const text = (await guidance.innerText()).trim();
        assert.notEqual(text, tr("uploadUnreachable"), "the ended sign-in is not reported as a connection problem");
        const link = status.getByRole("link", { name: tr("signInNewTab"), exact: true });
        assert.equal(await link.count(), 1, `sign-in guidance under Publish (got "${text}")`);
        assert.equal(await link.getAttribute("href"), "/login?next=%2Fupload");
        assert.equal(await link.getAttribute("target"), "_blank");
        assert.equal(await page.getByText(tr("signInNewTab"), { exact: true }).count(), 1, "said once");
        assert.equal(await submit.textContent(), tr("tryAgain"));
        assert.equal(new URL(page.url()).pathname, "/upload", "the page with the chosen file stays open");
        assert.equal(await input.getAttribute("aria-invalid"), null, "not a problem with the file");
        assert.equal(await input.evaluate((node: HTMLInputElement) => node.files?.[0]?.name), "synthetic-photo.jpg");
        assert.equal(await caption.inputValue(), "Session retry " + locale);
        assert.equal(posts, 2);
        assert.deepEqual(puts.map(({ status }) => status), [204]);
        const id = puts[0].id;
        assert.deepEqual((await ownerRows(owner)).map(({ id, status }) => ({ id, status })), [{ id, status: "draft" }]);
        assert.equal((await fetch(fx.origin + "/api/media/" + id)).status, 404, "the draft stays private");
        t.diagnostic(JSON.stringify({ locale, ending, guidance: text }));

        // Try again before signing in: the same guidance, and nothing new is sent or saved.
        await guidance.evaluate((node) => node.setAttribute("data-first", ""));
        if (touch) await submit.tap(); else { await submit.focus(); await page.keyboard.press("Enter"); }
        await status.locator("p.error:not([data-first])").waitFor();
        assert.equal((await status.locator("p.error").innerText()).trim(), text);
        assert.equal(posts, 3);
        assert.deepEqual(puts.map(({ status }) => status), [204]);

        // Sign in again in the new tab; this page keeps its file and details.
        const opened = context.waitForEvent("page");
        if (touch) await link.tap(); else { await link.focus(); await page.keyboard.press("Enter"); }
        const tab = await opened;
        await tab.waitForLoadState();
        assert.equal(new URL(tab.url()).pathname + new URL(tab.url()).search, "/login?next=%2Fupload");
        await signInWithCode(tab, tr, owner.email);
        await tab.close();
        assert.equal(await caption.inputValue(), "Session retry " + locale);

        if (touch) await submit.tap(); else { await submit.focus(); await page.keyboard.press("Enter"); }
        const view = status.getByRole("link", { name: tr("viewPublished") });
        await view.waitFor();
        assert.equal(await view.getAttribute("href"), "/media/" + id);
        assert.deepEqual(puts, [{ id, status: 204 }, { id, status: 409 }]);
        assert.deepEqual(await ownerRows(owner), [{ id, status: "published", caption: "Session retry " + locale }]);
        assert.equal((await fetch(fx.origin + "/api/media/" + id)).status, 200);
      } finally {
        await context.close();
      }
    });
  }
});

test("HERO-30: lost connection and a busy server at Publish keep their own retry message", { timeout: 200_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) for (const fault of ["network", "busy"] as Fault[]) {
    await t.test(`${locale}, publish ${fault}`, async () => {
      const tr = translations(locale);
      const owner = await fx.account("hero30-fault");
      t.after(() => fx.cleanup(owner));
      await fx.published(owner, { caption: "Earlier capture" });
      const context = await fx.signedInContext(browser, owner, { viewport: { width: 1280, height: 820 } });
      try {
        let posts = 0;
        await context.route("**/*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== fx.origin) return route.abort();
          if (request.method() !== "POST" || url.pathname !== "/upload") return route.continue();
          // The second Server Action of the first attempt is Publish.
          if (++posts !== 2) return route.continue();
          if (fault === "network") return route.abort("connectionreset");
          return route.fulfill({ status: 503, contentType: "text/html", body: "<!doctype html><title>Busy</title>" });
        });
        const { page, status, submit } = await openUpload(context, locale, tr);
        await submit.focus();
        await page.keyboard.press("Enter");
        await status.getByText(tr("uploadUnreachable"), { exact: true }).waitFor();
        assert.equal(await status.getByRole("link").count(), 0, "no sign-in guidance for a connection problem");
        assert.equal(await submit.textContent(), tr("tryAgain"));
        await submit.click();
        await status.getByRole("link", { name: tr("viewPublished") }).waitFor();
        assert.equal((await ownerRows(owner)).filter(({ status }) => status === "published").length, 1);
      } finally {
        await context.close();
      }
    });
  }
});

/** Makes the app's next check for an active account behind a sign-in fail once (the fixture fault, see db-fault.mjs). */
async function verifierUnavailableOnce() {
  await writeFile(fx.faultPath + ".log", "", { mode: 0o600 });
  await writeFile(fx.faultPath + ".next", JSON.stringify({ accountCheck: true }), { mode: 0o600 });
  await rename(fx.faultPath + ".next", fx.faultPath);
}
const verifierFailures = async () =>
  (await readFile(fx.faultPath + ".log", "utf8").catch(() => "")).split("\n").filter((line) => line === "account-check").length;

test("HERO-30: when the sign-in cannot be checked at Publish, that submission ends retryable and only an explicit Try again publishes", { timeout: 200_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    await t.test(`${locale}, session verifier unavailable once`, async () => {
      const tr = translations(locale);
      const owner = await fx.account("hero30-verifier");
      t.after(() => fx.cleanup(owner));
      await fx.published(owner, { caption: "Earlier capture" });
      const context = await fx.signedInContext(browser, owner, { viewport: { width: 1280, height: 820 } });
      try {
        const puts: { id: string; status: number }[] = [];
        const answers: { method: string; path: string; status: number; location: string | null; cache: string | null; retryAfter: string | null }[] = [];
        let posts = 0;
        await context.route("**/*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== fx.origin) return route.abort();
          if (request.method() === "POST" && url.pathname === "/upload") posts++;
          const upload = /^\/api\/upload\/([^/]+)$/.exec(url.pathname);
          if (request.method() !== "PUT" || !upload) return route.continue();
          const response = await route.fetch({ maxRedirects: 0 });
          puts.push({ id: upload[1], status: response.status() });
          // The file is in; the session check behind the Publish request is unavailable once.
          if (puts.length === 1 && response.status() === 204) await verifierUnavailableOnce();
          await route.fulfill({ response });
        });
        const { page, input, caption, submit, status } = await openUpload(context, locale, tr);
        page.on("response", (response) => {
          const request = response.request();
          if (request.method() === "GET" && !request.isNavigationRequest()) return;
          const headers = response.headers();
          answers.push({ method: request.method(), path: new URL(response.url()).pathname, status: response.status(),
            location: headers.location ?? null, cache: headers["cache-control"] ?? null, retryAfter: headers["retry-after"] ?? null });
        });
        await submit.focus();
        await page.keyboard.press("Enter");

        await status.getByText(tr("uploadUnreachable"), { exact: true }).waitFor().catch(async (error) => {
          throw new Error("No retryable answer under Publish: " + JSON.stringify({
            page: new URL(page.url()).pathname, status: (await status.innerText().catch(() => "(form gone)")).trim(),
            rows: await ownerRows(owner), guestStatus: puts[0] && (await fetch(fx.origin + "/api/media/" + puts[0].id)).status,
            verifierFailures: await verifierFailures(), posts, answers,
          }), { cause: error });
        });
        await page.waitForFunction(() => !document.querySelector("#upload-status progress"));
        assert.equal(await verifierFailures(), 1, "the verifier failed for exactly this submission");
        assert.equal(await status.getByRole("link").count(), 0, "not reported as a definite sign-out");
        assert.equal(await submit.textContent(), tr("tryAgain"));
        // The Publish request ended where it was refused: no redirect, nothing sent on to sign-in.
        // Server Actions of this attempt: the draft is created (200), then Publish is refused (503).
        const publish = answers.filter(({ method, path }) => method === "POST" && path === "/upload");
        assert.deepEqual(publish.map(({ status, location, retryAfter }) => ({ status, location, retryAfter })),
          [{ status: 200, location: null, retryAfter: null }, { status: 503, location: null, retryAfter: "5" }], JSON.stringify(answers));
        assert.equal(publish[1].cache, "no-store");
        assert.equal(answers.filter(({ status }) => status >= 300 && status < 400).length, 0, JSON.stringify(answers));
        assert.equal(answers.filter(({ path }) => path === "/login").length, 0, JSON.stringify(answers));
        assert.equal(new URL(page.url()).pathname, "/upload");
        assert.equal(posts, 2);
        assert.deepEqual(puts.map(({ status }) => status), [204]);
        const id = puts[0].id;
        assert.equal(await input.evaluate((node: HTMLInputElement) => node.files?.[0]?.name), "synthetic-photo.jpg");
        assert.equal(await caption.inputValue(), "Session retry " + locale);
        // Sessions work again; without a new press nothing changes on its own.
        await page.waitForTimeout(2_000);
        assert.deepEqual(await ownerRows(owner), [{ id, status: "draft", caption: "Session retry " + locale }]);
        assert.equal((await fetch(fx.origin + "/api/media/" + id)).status, 404, "the draft stays private");
        assert.equal(posts, 2);

        await submit.focus();
        await page.keyboard.press("Enter");
        const view = status.getByRole("link", { name: tr("viewPublished") });
        await view.waitFor();
        assert.equal(await view.getAttribute("href"), "/media/" + id);
        assert.deepEqual(puts, [{ id, status: 204 }, { id, status: 409 }]);
        assert.deepEqual(await ownerRows(owner), [{ id, status: "published", caption: "Session retry " + locale }]);
        assert.equal((await fetch(fx.origin + "/api/media/" + id)).status, 200);
        assert.equal(await verifierFailures(), 1);
        t.diagnostic(JSON.stringify({ locale, publishAnswers: publish, retryPosts: posts }));

        // A page visit while sessions cannot be checked still goes to sign-in. The finished form's tab is closed first
        // so nothing else in the browser can meet the one failure.
        await page.close();
        await verifierUnavailableOnce();
        // (Sessions work again by the time sign-in loads, so it sends the signed-in owner back to Upload.)
        const visit = await context.newPage();
        const arrived = await visit.goto(fx.origin + "/upload");
        assert.equal(await verifierFailures(), 1);
        const chain: string[] = [];
        for (let hop = arrived?.request() ?? null; hop; hop = hop.redirectedFrom()) {
          const { pathname, search } = new URL(hop.url());
          chain.unshift(pathname + search);
        }
        assert.deepEqual(chain.slice(0, 2), ["/upload", "/login?next=%2Fupload"], JSON.stringify(chain));
      } finally {
        await context.close();
      }
    });
  }
});

test("HERO-30: Upload still sends a guest to sign-in and back, and another account cannot take over the draft", { timeout: 120_000 }, async (t) => {
  const browser = await launchTestBrowser(t);
  for (const locale of ["en", "es-CR"] as const) {
    const guest = await browser.newContext();
    try {
      await guest.addCookies([{ name: "bh-locale", value: locale, url: fx.origin }]);
      const page = await guest.newPage();
      await page.goto(fx.origin + "/upload");
      const landed = new URL(page.url());
      assert.equal(landed.pathname, "/login", `${locale}: guest`);
      assert.equal(landed.searchParams.get("next"), "/upload");
    } finally {
      await guest.close();
    }
  }

  const tr = translations("en");
  const owner = await fx.account("hero30-owner");
  const other = await fx.account("hero30-other");
  t.after(() => fx.cleanup(owner));
  t.after(() => fx.cleanup(other));
  await fx.published(owner, { caption: "Earlier capture" });
  await fx.published(other, { caption: "Earlier capture" });
  const context = await fx.signedInContext(browser, owner, { viewport: { width: 1280, height: 820 } });
  try {
    let id = "";
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== fx.origin) return route.abort();
      const upload = /^\/api\/upload\/([^/]+)$/.exec(url.pathname);
      if (request.method() !== "PUT" || !upload || id) return route.continue();
      const response = await route.fetch({ maxRedirects: 0 });
      id = upload[1];
      await context.clearCookies({ name: /session_token/ });
      await route.fulfill({ response });
    });
    const { page, status, submit } = await openUpload(context, "en", tr);
    await submit.click();
    await status.getByRole("link", { name: tr("signInNewTab"), exact: true }).waitFor();
    // Someone else signs in on this browser and presses Try again on the owner's still-open form.
    await context.addCookies(fx.cookies(other));
    await submit.click();
    await status.locator("p.error").waitFor();
    await page.waitForFunction(() => !document.querySelector("#upload-status progress"));
    assert.equal(await status.getByRole("link", { name: tr("viewPublished") }).count(), 0);
    const row = await fx.operator.query("select owner_id, status from public.media where id = $1", [id]);
    assert.deepEqual(row.rows, [{ owner_id: owner.id, status: "draft" }]);
    assert.equal((await fx.operator.query("select count(*)::int n from public.media where owner_id = $1", [other.id])).rows[0].n, 1);
    assert.equal((await fetch(fx.origin + "/api/media/" + id)).status, 404);
    t.diagnostic(JSON.stringify({ otherAccountRetry: (await status.innerText()).trim() }));
  } finally {
    await context.close();
  }
});
