// Page structure for keyboard and screen reader visitors (accessibility review of 3feff02): every page has its own
// title, a skip link past the header, an idle beach preview that is not named like its section, a file field that
// says what is wrong with the file, and a sign-in confirmation that keyboard focus lands on.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { mailLink, requestLink } from "./lib/browser-email-auth.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { fixtureMailboxes } from "./lib/fixture-mailboxes.mts";
import { launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";

let fx: BrowserStack;
before(async () => { fx = await startBrowserStack(); });
after(async () => { await fx?.stop(); });

const PHOTO = fileURLToPath(new URL("./fixtures/synthetic-photo.jpg", import.meta.url));
const SKIP = /^(Skip to content|Ir al contenido)$/;
const SKIP_TARGETS = ["main-content", "coastal-content", "landing-hero"];

const TITLES = {
  en: { gallery: "Find your footage · BeachHero", detail: "Footage detail · BeachHero", privacy: "Privacy · BeachHero", login: "Sign in · BeachHero",
    upload: "Publish a capture · BeachHero", mine: "My uploads · BeachHero", settings: "Settings · BeachHero", reports: "Open reports · BeachHero",
    missing: "Page not found · BeachHero" },
  es: { gallery: "Encuentre sus fotos y videos · BeachHero", detail: "Detalles de la captura · BeachHero", privacy: "Privacidad · BeachHero", login: "Ingresar · BeachHero",
    upload: "Publicar una captura · BeachHero", mine: "Mis publicaciones · BeachHero", settings: "Configuración · BeachHero", reports: "Reportes abiertos · BeachHero",
    missing: "Página no encontrada · BeachHero" },
} as const;

async function inLocale(page: Page, app: string, locale: "en" | "es-CR") {
  await page.context().addCookies([{ name: "bh-locale", value: locale, url: app }]);
}

// The first Tab from a fresh page reaches a visible skip link, and Enter moves focus into the page's content.
async function assertSkipLink(page: Page, label: string) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const box = element?.getBoundingClientRect();
    return { text: element?.textContent?.trim() ?? "", visible: Boolean(box && box.width > 0 && box.height > 0 && box.top >= 0 && box.left >= 0) };
  });
  assert.match(first.text, SKIP, `${label}: the first Tab stop is the skip link`);
  assert.equal(first.visible, true, `${label}: the skip link is on screen when focused`);
  await page.keyboard.press("Enter");
  const target = await page.evaluate(() => document.activeElement?.id ?? "");
  assert.ok(SKIP_TARGETS.includes(target), `${label}: Enter moves focus into the content (got "${target}")`);
}

test("HERO-2: every page has its own title and a skip link, in English and Spanish", { timeout: 200_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("page-structure");
  const moderator = await fx.account("page-structure-mod", { moderator: true });
  t.after(() => fx.cleanup(owner));
  t.after(() => fx.cleanup(moderator));
  const username = `struct${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const clip = await fx.published(owner, { kind: "clip", beach: "uvita", capturedOn: "2025-12-04", caption: "Synthetic structure clip" });
  fx.sql("update public.profiles set username = :'name' where id = :'id';", { id: owner.id, name: username });

  for (const [locale, titles] of [["en", TITLES.en], ["es-CR", TITLES.es]] as const) {
    const guest = await newMobilePage(browser, { width: 390, height: 844 });
    // The maps on / and /map come from the suites' fake Google script, so networkidle never waits on Google.
    await fakeGoogle(guest);
    await inLocale(guest, app, locale);
    const guestPages = [
      ["/", null], ["/gallery", titles.gallery], ["/map", null], ["/privacy", titles.privacy], ["/login", titles.login],
      [`/media/${clip.id}`, titles.detail], [`/u/${username}`, null], ["/no-such-page", titles.missing],
    ] as const;
    const seen = new Map<string, string>();
    for (const [path, title] of guestPages) {
      await guest.goto(app + path, { waitUntil: "networkidle" });
      const actual = await guest.title();
      if (title) assert.equal(actual, title, `${locale} ${path}: title`);
      else assert.ok(actual.length > 0, `${locale} ${path}: has a title`);
      if (path !== "/") assert.notEqual(actual, "BeachHero", `${locale} ${path}: more than the site name`);
      assert.equal(seen.get(actual), undefined, `${locale} ${path}: title "${actual}" is also used by ${seen.get(actual)}`);
      seen.set(actual, path);
      await assertSkipLink(guest, `${locale} ${path}`);
    }
    await guest.close();

    for (const [account, path, title] of [[owner, "/upload", titles.upload], [owner, "/me", titles.mine], [owner, "/settings", titles.settings],
      [moderator, "/mod", titles.reports]] as const) {
      const page = await fx.signedInPage(browser, account, { viewport: { width: 390, height: 844 }, locale: "en-US" });
      await inLocale(page, app, locale);
      await page.goto(app + path, { waitUntil: "networkidle" });
      assert.equal(await page.title(), title, `${locale} ${path}: title`);
      await assertSkipLink(page, `${locale} ${path}`);
      await page.context().close();
    }
  }
});

test("HERO-2: the idle beach preview is not named like its section", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  for (const [locale, preview, section] of [["en", "Beach preview", "Choose your beach"], ["es-CR", "Vista previa de la playa", "Elija su playa"]] as const) {
    const page = await newMobilePage(browser, { width: 390, height: 844 });
    await fakeGoogle(page);
    await inLocale(page, app, locale);
    await page.goto(app, { waitUntil: "networkidle" });
    const names = await page.evaluate(() => [...document.querySelectorAll("section[aria-labelledby], [role=region][aria-labelledby], [role=region][aria-label]")].map((element) => {
      const ids = element.getAttribute("aria-labelledby");
      return ids ? ids.split(" ").map((id) => document.getElementById(id)?.textContent?.trim()).join(" ") : element.getAttribute("aria-label");
    }));
    assert.ok(names.includes(preview), `${locale}: the idle preview is named "${preview}" (got ${JSON.stringify(names)})`);
    assert.ok(names.includes(section), `${locale}: the section is still named "${section}"`);
    assert.equal(new Set(names).size, names.length, `${locale}: no two landmarks share a name (${JSON.stringify(names)})`);
    await page.close();
  }
});

test("HERO-2: a file the site cannot take is said next to the file field when it is chosen", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const browser = await launchTestBrowser(t);
  const owner = await fx.account("page-structure-upload");
  t.after(() => fx.cleanup(owner));
  const page = await fx.signedInPage(browser, owner, { viewport: { width: 390, height: 844 }, locale: "en-US", isMobile: true, hasTouch: true });
  await page.goto(app + "/upload", { waitUntil: "networkidle" });
  const input = page.locator("input[type=file]");
  // The type check does not rely on the browser's accept filter: a script or a "show all files" choice can still hand over any file.
  await input.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a photo") });
  await page.locator("#upload-error").waitFor();
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  assert.equal(await input.getAttribute("aria-describedby"), "upload-error");
  assert.match(await page.locator("#upload-error").innerText(), /JPEG, PNG or WebP/);
  await input.setInputFiles(PHOTO);
  await page.locator("#upload-error").waitFor({ state: "detached" });
  assert.equal(await input.getAttribute("aria-invalid"), null);
  assert.equal(await input.getAttribute("aria-describedby"), null);
  // Pressing Upload with nothing chosen names the field too, and focus goes to it.
  await input.setInputFiles([]);
  await page.getByRole("button", { name: "Upload and publish" }).click({ force: true });
  await page.waitForFunction(() => document.activeElement?.getAttribute("type") === "file");
});

test("HERO-2: after the code is sent, keyboard focus is on the code field, described by the confirmation", { timeout: 60_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const mailboxes = fixtureMailboxes((email) => fx.sql(`select i.account_id from beachhero_private.better_auth_identities i
    join better_auth."user" u on u.id = i.subject where u.email = :'email';`, { email }), (id) => fx.cleanup(id));
  t.after(() => mailboxes.cleanUp());
  const browser = await launchTestBrowser(t);
  const page = await newMobilePage(browser, { width: 390, height: 844 });
  await page.goto(app + "/login", { waitUntil: "networkidle" });
  const email = mailboxes.next("focus");
  await requestLink(page, email);
  await mailLink(fx.inbox, app, email);
  const focus = await page.evaluate(() => {
    const field = document.activeElement;
    return { name: field?.getAttribute("name"), autocomplete: field?.getAttribute("autocomplete"),
      described: (field?.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ") };
  });
  assert.equal(focus.name, "code", `focus is on the code field, not the page (got ${JSON.stringify(focus)})`);
  assert.equal(focus.autocomplete, "one-time-code");
  assert.match(focus.described, /We sent a code to your email/);
});
