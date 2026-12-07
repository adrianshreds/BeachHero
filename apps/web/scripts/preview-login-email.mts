// Renders the login email for a visual check: html + text files and screenshots (light and dark, English and
// es-CR, desktop and narrow phone, plus the text-header fallback). Synthetic link and code only. A browser cannot
// open cid: references, so each cid: image is answered with the matching attachment's bytes, the way a mail app
// shows an inline image; any other request is refused, so a remote file would fail the check.
//   node --experimental-strip-types scripts/preview-login-email.mts <output-folder>
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { renderLoginEmail, type LoginEmail, type LoginEmailLocale } from "../src/lib/email/login-email.ts";

const out = resolve(process.argv[2] ?? "login-email-preview");
mkdirSync(out, { recursive: true });
// The html as a mail app shows it: cid: references point at the message's own attachments.
const inlined = (email: LoginEmail) => email.html.replace(/src="cid:([^"]+)"/g, (_, cid: string) => {
  const part = email.attachments.find((attachment) => attachment.cid === cid);
  if (!part) throw new Error(`no attachment for cid:${cid}`);
  return `src="data:${part.contentType};base64,${part.content.toString("base64")}"`;
});
const remote: string[] = [];

const browser = await chromium.launch({ channel: "chromium", args: ["--lang=en-US"] });
const views = [
  { name: "desktop", viewport: { width: 760, height: 760 } },
  { name: "phone", viewport: { width: 375, height: 760 } },
] as const;
const files: string[] = [];
try {
  for (const locale of ["en", "es-CR"] as LoginEmailLocale[]) {
    const email = renderLoginEmail({
      link: "https://beachhero.test/auth/callback?token=synthetic&browser=synthetic", code: "K7M2QXH9", locale, ttlMinutes: 5,
    });
    writeFileSync(join(out, `login-email.${locale}.html`), email.html);
    writeFileSync(join(out, `login-email.${locale}.txt`), `Subject: ${email.subject}\n\n${email.text}`);
    for (const scheme of ["light", "dark"] as const) {
      for (const view of views) {
        const context = await browser.newContext({ viewport: view.viewport, colorScheme: scheme, deviceScaleFactor: 2 });
        await context.route("**/*", (route) => { remote.push(route.request().url()); return route.abort(); });
        const page = await context.newPage();
        await page.setContent(inlined(email), { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready);
        const logo = await page.locator("img").evaluate((image: HTMLImageElement) => ({ loaded: image.complete && image.naturalWidth === 512, width: image.width }));
        if (!logo.loaded) throw new Error(`logo did not load in ${locale} ${scheme} ${view.name}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (overflow > 0) throw new Error(`horizontal overflow ${overflow}px in ${locale} ${scheme} ${view.name}`);
        // The card must stay light in both schemes: the slate logo and the dark text sit on it.
        const colors = await page.evaluate(() => ({
          card: getComputedStyle(document.querySelector(".bh-card")!).backgroundColor,
          heading: getComputedStyle(document.querySelector(".bh-heading")!).color,
          page: getComputedStyle(document.body).backgroundColor,
        }));
        if (colors.card !== "rgb(255, 255, 255)" || colors.heading !== "rgb(31, 50, 59)") {
          throw new Error(`card colors wrong in ${locale} ${scheme} ${view.name}: ${JSON.stringify(colors)}`);
        }
        const wantPage = scheme === "dark" ? "rgb(31, 50, 59)" : "rgb(239, 243, 242)";
        if (colors.page !== wantPage) throw new Error(`page color wrong in ${locale} ${scheme} ${view.name}: ${colors.page}`);
        const file = join(out, `login-email.${locale}.${scheme}.${view.name}.png`);
        await page.screenshot({ path: file, fullPage: true });
        files.push(file);
        await context.close();
      }
    }
  }
  // Images hidden by the mail app: the alt text must still read as the wordmark.
  // Text header: what the email shows if the bundled logo were ever unusable.
  for (const [name, html] of [
    ["images-blocked", renderLoginEmail({ link: "https://beachhero.test/a", code: "K7M2QXH9", locale: "en", ttlMinutes: 5 }).html],
    ["text-header", renderLoginEmail({ link: "https://beachhero.test/a", code: "K7M2QXH9", locale: "en", ttlMinutes: 5, logo: "text" }).html],
  ] as const) {
    const context = await browser.newContext({ viewport: views[0].viewport, deviceScaleFactor: 2 });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load" });
    const file = join(out, `login-email.en.light.desktop.${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    files.push(file);
    await context.close();
  }
} finally {
  await browser.close();
}
if (remote.length) throw new Error(`the email asked for remote files: ${remote.join(", ")}`);
console.log(files.join("\n"));
