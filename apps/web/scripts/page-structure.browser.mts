// Page structure for keyboard and screen reader visitors (accessibility review of 3feff02): every page has its own
// title, a skip link past the header, an idle beach preview that is not named like its section, a file field that
// says what is wrong with the file, and a sign-in confirmation that keyboard focus lands on.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import sharp from "sharp";
import { mailLink, requestLink } from "./lib/browser-email-auth.mts";
import { startBrowserStack, type BrowserStack } from "./lib/browser-stack.mts";
import { startApp } from "./lib/stack.mts";
import { fixtureMailboxes } from "./lib/fixture-mailboxes.mts";
import { launchTestBrowser, localUrl, newMobilePage } from "./lib/browser-harness.mts";
import { fakeGoogle } from "./lib/fake-google-maps.mts";
import { clipFixture, fixtureMediaTools } from "./lib/clip-duration-media.mts";
import { translations } from "../src/lib/i18n/messages.ts";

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

test("the hosted sign-in form keeps keyboard outlines in view on short phones", { timeout: 45_000 }, async (t) => {
  const browser = await launchTestBrowser(t, { scrollbars: true });
  const ingress = randomBytes(32).toString("hex");
  const hosted = await startApp(fx.stack, { extraEnv: {
    BEACHHERO_DEPLOYMENT: "hosted", APP_ORIGIN: "https://beachhero-qa.invalid",
    BEACHHERO_INGRESS_KEY: ingress, BEACHHERO_TEST_SMTP_PORT: "",
    BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: "127.0.0.1", BEACHHERO_SMTP_PORT: "1",
    BEACHHERO_SMTP_USER: "unused-fixture", BEACHHERO_SMTP_PASS: randomUUID(),
    BEACHHERO_MAIL_FROM: "fixture@beachhero-qa.invalid",
  } });
  t.after(() => hosted.stop());

  for (const locale of ["en", "es-CR"] as const) {
    for (const largeText of [false, true]) {
      const page = await newMobilePage(browser, { width: 390, height: 500 });
      try {
        await inLocale(page, hosted.origin, locale);
        await page.route("**/*", (route) => {
          const request = route.request();
          if (new URL(request.url()).origin !== hosted.origin) return route.abort();
          return route.continue({ headers: { ...request.headers(),
            "x-beachhero-ingress-key": ingress, "x-beachhero-client-ip": "127.0.0.1" } });
        });
        assert.equal((await page.goto(`${hosted.origin}/login`, { waitUntil: "networkidle" }))?.status(), 200);
        if (largeText) await page.addStyleTag({ content: "html { font-size: 32px !important; }" });

        const tr = translations(locale);
        const form = page.getByRole("form", { name: tr("emailSignIn") });
        const email = form.getByLabel(tr("email"), { exact: true });
        for (let step = 0; step < 24 && !(await email.evaluate((el) => el === document.activeElement)); step++) {
          await page.keyboard.press("Tab");
        }
        assert.ok(await email.evaluate((el) => el === document.activeElement), `${locale}: Tab reaches Email`);
        for (const control of [form.getByRole("button", { name: tr("continueWithEmail") }),
          page.locator("main details > summary")]) {
          await page.keyboard.press("Tab");
          const clearance = await control.evaluate(async (el) => {
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            if (el !== document.activeElement || !el.matches(":focus-visible")) return null;
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const outset = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
            const viewport = window.visualViewport!;
            return Math.min(rect.top - viewport.offsetTop, viewport.offsetTop + viewport.height - rect.bottom) - outset;
          });
          assert.ok(clearance !== null && clearance >= 0, `${locale}, doubled text ${largeText}: outline clearance ${clearance}px`);
        }
      } finally { await page.context().close(); }
    }
  }
});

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

// HERO-26: the unsupported-file message sits right under the file field (it used to be drawn under Publish, off the
// first screen), stays announced and tied to the field, gives the field the Coastal error border and clears on a good
// file. A failure that is not about the file (the connection) still reports under Publish. English and Costa Rican
// Spanish at 360/390 (emulated touch) and 820/1280 (keyboard, classic scrollbar). Browser emulation, not a phone.
test("HERO-26: an unsupported file is said beside the file field; connection failures stay by Publish", { timeout: 240_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const touch = await launchTestBrowser(t);
  const classic = await launchTestBrowser(t, { scrollbars: true });
  const owner = await fx.account("page-structure-field-error");
  t.after(() => fx.cleanup(owner));
  const TEXT = {
    en: { file: "Photo or short clip", beach: "Beach", submit: "Upload and publish", retry: "Try again",
      type: "Use a JPEG, PNG or WebP photo, or an MP4, WebM or MOV clip.",
      unreachable: "Could not reach BeachHero. Check your connection and try again. Your file is still selected." },
    "es-CR": { file: "Foto o video corto", beach: "Playa", submit: "Subir y publicar", retry: "Intentar de nuevo",
      type: "Use una foto JPEG, PNG o WebP, o un video MP4, WebM o MOV.",
      unreachable: "No se pudo comunicar con BeachHero. Revise su conexión e intente de nuevo. Su archivo sigue seleccionado." },
  } as const;
  const DANGER = "rgb(134, 43, 33)";
  const failures: string[] = [];
  const check = (ok: boolean, message: string) => { if (!ok) failures.push(message); };
  for (const locale of ["en", "es-CR"] as const) for (const width of [360, 390, 820, 1280]) {
    const L = TEXT[locale];
    const phone = width < 700;
    const where = `${width}px ${phone ? "touch" : "keyboard"} (${locale})`;
    const page = await fx.signedInPage(phone ? touch : classic, owner,
      { viewport: { width, height: phone ? 740 : 800 }, locale: "en-US", isMobile: phone, hasTouch: phone });
    await inLocale(page, app, locale);
    await page.goto(app + "/upload", { waitUntil: "networkidle" });
    const input = page.getByLabel(L.file, { exact: true });
    const submit = page.getByRole("button", { name: new RegExp(`^(${L.submit}|${L.retry})$`) });
    const restBorder = await input.evaluate((e) => getComputedStyle(e).borderTopColor);
    /** Where the file message is, relative to the field (and its label), the form and the screen, as drawn. */
    const read = () => page.evaluate((text) => {
      const field = document.querySelector<HTMLInputElement>("input[type=file]")!;
      const form = field.form!;
      const holders = [...form.querySelectorAll<HTMLElement>("p")].filter((e) => e.innerText.trim() === text);
      const message = holders[0] ?? null;
      const f = field.getBoundingClientRect();
      const m = message?.getBoundingClientRect();
      const button = form.querySelector("button[type=submit]")!.getBoundingClientRect();
      const visible = (r: DOMRect, e: Element) => {
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= document.documentElement.clientWidth && Boolean(hit && (hit === e || e.contains(hit)));
      };
      const described = (field.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.innerText.trim() ?? "");
      return {
        copies: holders.length, ids: document.querySelectorAll("#upload-error").length,
        gap: m ? m.top - f.bottom : null, aligned: m ? Math.abs(m.left - f.left) <= 1 && m.right <= f.right + 1 : false,
        beforeBeach: message ? Boolean(message.compareDocumentPosition(form.querySelector("select[name=beach]")!) & Node.DOCUMENT_POSITION_FOLLOWING) : false,
        inStatus: Boolean(message?.closest("#upload-status")), belowButton: m ? m.top >= button.bottom : false,
        announced: Boolean(message?.closest("[role=alert], [role=status], [aria-live=polite], [aria-live=assertive]")),
        invalid: field.getAttribute("aria-invalid"), described, border: getComputedStyle(field).borderTopColor,
        fieldVisible: visible(f, field) && field.closest("label")!.getBoundingClientRect().top >= 0, messageVisible: m ? visible(m, message!) : false,
        focused: document.activeElement === field, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        order: [...form.querySelectorAll("label, p.muted, button[type=submit], #upload-status")].map((e) => e.matches("label") ? "field" : e.matches("p") ? "notice" : e.matches("button") ? "button" : "status").join(","),
      };
    }, text);
    let text: string = L.type;

    // 1. An unsupported file (a .txt handed over past the accept filter) is said at once, under the field.
    await input.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic, not a photo") });
    await input.evaluate((e) => e.scrollIntoView({ block: "center" }));
    let s = await read();
    check(s.copies === 1 && s.ids === 1, `${where}: one copy of the file message (${s.copies} copies, ${s.ids} #upload-error)`);
    check(s.gap !== null && s.gap >= 0 && s.gap <= 16, `${where}: message within 16 px under the field (gap ${s.gap})`);
    check(s.aligned && s.beforeBeach && !s.inStatus, `${where}: message beside the field, before Beach, outside the submit status (aligned ${s.aligned}, before beach ${s.beforeBeach}, in status ${s.inStatus})`);
    check(s.announced, `${where}: the message is in a live region`);
    check(s.invalid === "true" && s.described.includes(text), `${where}: field invalid and described by the message (${s.invalid}, ${JSON.stringify(s.described)})`);
    check(s.border === DANGER, `${where}: field has the Coastal error border (${s.border})`);
    check(s.fieldVisible && s.messageVisible, `${where}: field and full message on screen (${s.fieldVisible}/${s.messageVisible})`);
    check(s.overflow <= 0, `${where}: no horizontal overflow (${s.overflow})`);
    check(s.order === "field,field,field,field,notice,button,status", `${where}: form order unchanged (${s.order})`);

    // 2. Publish with the bad file, from the bottom of the page: focus goes back to the field, the message is in view.
    await page.getByRole("combobox", { name: L.beach, exact: true }).selectOption("pavones");
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    if (phone) await submit.tap();
    else { await submit.focus(); await page.keyboard.press("Enter"); }
    await page.waitForFunction(() => document.activeElement?.getAttribute("type") === "file");
    s = await read();
    check(s.focused && s.fieldVisible && s.messageVisible, `${where}: after Publish, focus on the field with field and message in view (${s.focused}/${s.fieldVisible}/${s.messageVisible})`);
    check(s.copies === 1, `${where}: still one copy after Publish (${s.copies})`);
    check((await submit.textContent()) === L.submit, `${where}: a file problem does not turn the button into a retry`);

    // 3. A good file clears the message, the invalid state and the border.
    await input.setInputFiles(PHOTO);
    s = await read();
    check(s.copies === 0 && s.ids === 0 && s.invalid === null && s.described.length === 0 && s.border === restBorder,
      `${where}: a good file clears everything (copies ${s.copies}, invalid ${s.invalid}, described ${JSON.stringify(s.described)}, border ${s.border} vs ${restBorder})`);

    // 4. A failure that is not about the file stays in the status under Publish, with a retry.
    await page.route((url) => url.pathname === "/upload", (route) => route.request().method() === "POST" ? route.abort("connectionrefused") : route.continue());
    if (phone) await submit.tap(); else { await submit.focus(); await page.keyboard.press("Enter"); }
    text = L.unreachable;
    await page.getByRole("status").getByText(text, { exact: true }).waitFor({ timeout: 15_000 });
    s = await read();
    check(s.copies === 1 && s.inStatus && s.belowButton && s.invalid === null, `${where}: connection failure under Publish, field not invalid (status ${s.inStatus}, below ${s.belowButton}, invalid ${s.invalid})`);
    check((await submit.textContent()) === L.retry, `${where}: connection failure offers a retry`);
    check(s.overflow <= 0, `${where}: no horizontal overflow with the status (${s.overflow})`);
    await page.context().close();
  }
  assert.deepEqual(failures, [], `${failures.length} HERO-26 failures`);
});

// HERO-26 follow-up (reviews of 99f54be): a file problem found after Publish (the clip checked as too long, the
// server refusing an unreadable clip or an oversized upload, an unsupported file at 200% text) sends focus back to the
// file field once it is enabled again, with its label, the field and the whole message on screen and nothing fixed
// over them, on short screens, at doubled text and in forced colours, by keyboard and by (emulated) touch, in both
// languages. The field still clears on a good file. Settings' avatar field keeps its own border and scrolling.
// HERO-26 (recheck of c2c8720): a photo the server's real decoder cannot open (a truncated JPEG) or will not open (more
// than 64 megapixels) is the same kind of file problem, while a connection failure after a good file stays under Publish.
test("HERO-26: a file problem found after Publish brings back the field with its whole message in view", { timeout: 420_000 }, async (t) => {
  const app = localUrl("APP_URL");
  const touch = await launchTestBrowser(t);
  const classic = await launchTestBrowser(t, { scrollbars: true });
  const directory = await mkdtemp(join(tmpdir(), "beachhero-hero26-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // A synthetic 21-second clip: past the 20-second limit by more than any browser rounding, so the page refuses it.
  const longClip = fixtureMediaTools ? clipFixture(directory, { name: "long", ext: "mp4", seconds: 21 }) : null;
  // A real JPEG cut after its first 24 bytes: its type and size pass the page, then the server's decoder refuses it.
  const truncated = { name: "truncated.jpg", mimeType: "image/jpeg", buffer: readFileSync(PHOTO).subarray(0, 24) };
  // A small, genuine 64.8-megapixel JPEG: past the decoder's 64-megapixel limit.
  const tooManyPixels = { name: "too-many-pixels.jpg", mimeType: "image/jpeg",
    buffer: await sharp({ create: { width: 9000, height: 7200, channels: 3, background: "navy" } }).jpeg().toBuffer() };
  type Problem = "clipTooLong" | "clipUnreadable" | "uploadPhotoSize" | "uploadType" | "photoPublishUnreadable" | "photoPublishResolution";
  type Case = { problem: Problem; width: number; height: number; input: "keyboard" | "touch"; double?: boolean; palette?: "light" | "dark"; retry?: boolean };
  const cases: Case[] = [];
  for (const [width, height, input] of [[360, 740, "keyboard"], [360, 568, "touch"], [390, 500, "touch"]] as const) {
    cases.push({ problem: "clipTooLong", width, height, input }, { problem: "clipUnreadable", width, height, input });
  }
  cases.push({ problem: "uploadPhotoSize", width: 390, height: 500, input: "touch" }, { problem: "clipUnreadable", width: 1280, height: 800, input: "keyboard" });
  for (const palette of [undefined, "light", "dark"] as const) {
    cases.push({ problem: "uploadType", width: 320, height: 568, input: "keyboard", double: true, palette },
      { problem: "uploadType", width: 390, height: 500, input: "touch", double: true, palette });
  }
  cases.push({ problem: "photoPublishUnreadable", width: 360, height: 740, input: "keyboard", retry: true },
    { problem: "photoPublishUnreadable", width: 360, height: 740, input: "touch" },
    { problem: "photoPublishUnreadable", width: 390, height: 500, input: "touch", double: true, palette: "dark", retry: true },
    { problem: "photoPublishResolution", width: 360, height: 740, input: "keyboard" });
  const failures: string[] = [];
  const check = (ok: boolean, message: string) => { if (!ok) failures.push(message); };
  let ran = 0;
  for (const locale of ["en", "es-CR"] as const) for (const c of cases) {
    const copy = translations(locale);
    const where = `${c.problem} ${c.width}x${c.height} ${c.input}${c.double ? " 200%" : ""}${c.palette ? ` forced-${c.palette}` : ""} (${locale})`;
    if (c.problem === "clipTooLong" && !longClip) { t.diagnostic(`skipped without ffmpeg: ${where}`); continue; }
    const owner = await fx.account(`hero26-${c.problem.toLowerCase()}`);
    const phone = c.input === "touch";
    const page = await fx.signedInPage(phone ? touch : classic, owner,
      { viewport: { width: c.width, height: c.height }, locale: "en-US", isMobile: phone, hasTouch: phone });
    try {
      await inLocale(page, app, locale);
      if (c.palette) await page.emulateMedia({ forcedColors: "active", colorScheme: c.palette });
      // The server's refusal of an oversized upload, without sending 50 MiB: the upload step answers 413.
      if (c.problem === "uploadPhotoSize") await page.route((url) => url.pathname.startsWith("/api/upload/"), (route) => route.fulfill({ status: 413 }));
      await page.goto(app + "/upload", { waitUntil: "networkidle" });
      if (c.double) await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
      const input = page.locator("input[type=file][name=file]");
      const text = copy(c.problem, { seconds: 20 });
      // Choosing the file sets the field off (the page may scroll to it): Publish comes from the bottom of the page.
      await input.setInputFiles(c.problem === "clipTooLong" ? longClip!
        : c.problem === "clipUnreadable" ? { name: "unreadable.mp4", mimeType: "video/mp4", buffer: Buffer.from("Synthetic, unreadable test clip") }
        : c.problem === "uploadPhotoSize" ? PHOTO
        : c.problem === "photoPublishUnreadable" ? truncated
        : c.problem === "photoPublishResolution" ? tooManyPixels
        : { name: "clip.avi", mimeType: "video/x-msvideo", buffer: Buffer.from("Synthetic unsupported clip") });
      await page.getByRole("combobox", { name: copy("beach"), exact: true }).selectOption("pavones");
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); scrollTo(0, document.documentElement.scrollHeight); });
      const submit = page.locator("form:has(input[name=file]) button[type=submit]");
      if (phone) await submit.tap();
      else { await submit.focus(); await page.keyboard.press("Enter"); }
      await page.locator("#upload-error").getByText(text, { exact: true }).waitFor({ timeout: 20_000 });
      await page.waitForFunction(() => document.activeElement?.getAttribute("name") === "file", null, { timeout: 5_000 }).catch(() => {});
      const s = await page.evaluate(() => {
        const field = document.querySelector<HTMLInputElement>("input[type=file][name=file]")!;
        const label = field.closest("label")!.getBoundingClientRect();
        const box = field.getBoundingClientRect();
        const message = document.getElementById("upload-error");
        const m = message?.getBoundingClientRect();
        const view = document.documentElement.clientHeight;
        const top = label.top, bottom = m?.bottom ?? box.bottom;
        // Anything fixed or sticky drawn over the visible part of the group (a navigation bar) counts as covering it.
        const covering = [...document.querySelectorAll<HTMLElement>("body *")].filter((e) => {
          const position = getComputedStyle(e).position;
          if (position !== "fixed" && position !== "sticky") return false;
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.top < Math.min(bottom, view) && r.bottom > Math.max(top, 0) && !e.contains(field);
        }).map((e) => e.className || e.tagName);
        const hits = (x: number, y: number, e: Element) => { const hit = document.elementFromPoint(x, y); return Boolean(hit && (hit === e || e.contains(hit))); };
        const fieldVisible = top >= 0 && box.bottom <= view && hits(box.left + box.width / 2, box.top + box.height / 2, field);
        const messageVisible = Boolean(m && message && m.top >= 0 && m.bottom <= view
          && hits(m.left + m.width / 2, m.top + 2, message) && hits(m.left + m.width / 2, m.bottom - 2, message));
        return { focused: document.activeElement === field, enabled: !field.disabled, fieldVisible, messageVisible, covering,
          group: Math.round(bottom - top), view, top: Math.round(top), bottom: Math.round(bottom),
          copies: document.querySelectorAll("#upload-error").length, inStatus: Boolean(message?.closest("#upload-status")),
          alert: message?.getAttribute("role"), described: field.getAttribute("aria-describedby"), invalid: field.getAttribute("aria-invalid"),
          button: field.form!.querySelector("button[type=submit]")!.textContent };
      });
      ran++;
      t.diagnostic(`${where}: ${JSON.stringify(s)}`);
      check(s.focused && s.enabled, `${where}: focus back on the enabled file field (focused ${s.focused}, enabled ${s.enabled})`);
      check(s.fieldVisible, `${where}: label and field on screen (label top ${s.top})`);
      // The label, the field and the message fit together in every case here, so all of the message must show.
      check(s.group <= s.view - 16, `${where}: the group fits the screen (${s.group} of ${s.view})`);
      check(s.messageVisible, `${where}: the whole message on screen (bottom ${s.bottom} of ${s.view})`);
      check(s.covering.length === 0, `${where}: nothing fixed over the field or message (${s.covering.join(", ")})`);
      check(s.copies === 1 && !s.inStatus && s.alert === "alert" && s.described === "upload-error" && s.invalid === "true",
        `${where}: one associated alert beside the field (copies ${s.copies}, in status ${s.inStatus}, role ${s.alert}, described ${s.described}, invalid ${s.invalid})`);
      check(s.button === copy("uploadPublish"), `${where}: a file problem does not turn Publish into a retry (${s.button})`);
      // A different good file (the oversized case already holds the synthetic photo).
      await input.setInputFiles({ name: "good-photo.jpg", mimeType: "image/jpeg", buffer: readFileSync(PHOTO) });
      const cleared = await page.evaluate(() => {
        const field = document.querySelector("input[type=file][name=file]")!;
        return { copies: document.querySelectorAll("#upload-error").length, invalid: field.getAttribute("aria-invalid"), described: field.getAttribute("aria-describedby") };
      });
      check(cleared.copies === 0 && cleared.invalid === null && cleared.described === null, `${where}: a good file clears the message (${JSON.stringify(cleared)})`);
      if (c.retry) {
        // With the good file, a connection failure is not about the file: it stays under Publish, with Try again.
        await page.route((url) => url.pathname === "/upload", (route) => route.request().method() === "POST" ? route.abort("connectionrefused") : route.continue());
        if (phone) await submit.tap(); else { await submit.focus(); await page.keyboard.press("Enter"); }
        await page.locator("#upload-status").getByText(copy("uploadUnreachable"), { exact: true }).waitFor({ timeout: 15_000 });
        const status = await page.evaluate(() => {
          const field = document.querySelector("input[type=file][name=file]")!;
          return { copies: document.querySelectorAll("#upload-error").length, invalid: field.getAttribute("aria-invalid"),
            described: field.getAttribute("aria-describedby"), button: field.closest("form")!.querySelector("button[type=submit]")!.textContent };
        });
        t.diagnostic(`${where} connection: ${JSON.stringify(status)}`);
        check(status.copies === 0 && status.invalid === null && status.described === null && status.button === copy("tryAgain"),
          `${where}: a connection failure stays under Publish with Try again, field not invalid (${JSON.stringify(status)})`);
      }
    } catch (error) {
      failures.push(`${where}: ${(error as Error).message.split("\n")[0]}`);
    } finally {
      await page.context().close();
      await fx.cleanup(owner);
    }
  }

  // Settings' avatar field is a file field too: the capture field's error border and scrolling are not its own.
  const member = await fx.account("hero26-avatar");
  t.after(() => fx.cleanup(member));
  fx.sql("update public.profiles set username = :'name' where id = :'id';", { id: member.id, name: `h26av${randomUUID().replaceAll("-", "").slice(0, 10)}` });
  for (const locale of ["en", "es-CR"] as const) {
    const where = `Settings avatar (${locale})`;
    const page = await fx.signedInPage(touch, member, { viewport: { width: 390, height: 844 }, locale: "en-US", isMobile: true, hasTouch: true });
    try {
      await inLocale(page, app, locale);
      await page.goto(app + "/settings", { waitUntil: "networkidle" });
      const avatar = page.locator("input[type=file][name=avatar]");
      const style = () => avatar.evaluate((e) => { const css = getComputedStyle(e); return { border: css.borderTopColor, margin: css.scrollMarginBlockStart }; });
      const before = await style();
      await avatar.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic, not a photo") });
      await avatar.locator("xpath=ancestor::form").locator("button[type=submit]").tap();
      await page.waitForFunction(() => document.querySelector("input[name=avatar]")?.getAttribute("aria-invalid") === "true", null, { timeout: 10_000 });
      const invalid = await style();
      ran++;
      t.diagnostic(`${where}: ${JSON.stringify({ before, invalid })}`);
      check(invalid.border === before.border && invalid.margin === "0px",
        `${where}: invalid avatar field keeps its own border and scrolling (border ${before.border} -> ${invalid.border}, scroll margin ${invalid.margin})`);
    } catch (error) {
      failures.push(`${where}: ${(error as Error).message.split("\n")[0]}`);
    } finally {
      await page.context().close();
    }
  }
  t.diagnostic(`${ran} cases measured`);
  assert.deepEqual(failures, [], `${failures.length} HERO-26 follow-up failures`);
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
