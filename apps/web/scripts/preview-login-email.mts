// Renders the login email for a visual check: html + text files and screenshots (light and dark, English and
// es-CR, desktop and narrow phone). Synthetic link and code only. The logo is served from this repo's public
// folder on a loopback port, so nothing leaves the machine.
//   node --experimental-strip-types scripts/preview-login-email.mts <output-folder>
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { renderLoginEmail, type LoginEmailLocale } from "../src/lib/email/login-email.ts";

const out = resolve(process.argv[2] ?? "login-email-preview");
mkdirSync(out, { recursive: true });
const publicDir = new URL("../public/", import.meta.url);

const server = createServer((request, response) => {
  if (request.url !== "/coastal/beachhero-logo.png") { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": "image/png" }).end(readFileSync(new URL("coastal/beachhero-logo.png", publicDir)));
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

const browser = await chromium.launch({ channel: "chromium", args: ["--lang=en-US"] });
const views = [
  { name: "desktop", viewport: { width: 760, height: 760 } },
  { name: "phone", viewport: { width: 375, height: 760 } },
] as const;
const files: string[] = [];
try {
  for (const locale of ["en", "es-CR"] as LoginEmailLocale[]) {
    const email = renderLoginEmail({
      link: "https://beachhero.test/auth/callback?token=synthetic&browser=synthetic", code: "K7M2QXH9", locale, ttlMinutes: 5, assetOrigin: origin,
    });
    writeFileSync(join(out, `login-email.${locale}.html`), email.html);
    writeFileSync(join(out, `login-email.${locale}.txt`), `Subject: ${email.subject}\n\n${email.text}`);
    for (const scheme of ["light", "dark"] as const) {
      for (const view of views) {
        const context = await browser.newContext({ viewport: view.viewport, colorScheme: scheme, deviceScaleFactor: 2 });
        const page = await context.newPage();
        await page.setContent(email.html, { waitUntil: "load" });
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
  // Images blocked: the alt text must still read as the wordmark.
  const email = renderLoginEmail({ link: "https://beachhero.test/a", code: "K7M2QXH9", locale: "en", ttlMinutes: 5, assetOrigin: origin });
  const context = await browser.newContext({ viewport: views[0].viewport, deviceScaleFactor: 2 });
  await context.route("**/*.png", (route) => route.abort());
  const page = await context.newPage();
  await page.setContent(email.html, { waitUntil: "load" });
  const file = join(out, "login-email.en.light.desktop.images-blocked.png");
  await page.screenshot({ path: file, fullPage: true });
  files.push(file);
  await context.close();
} finally {
  await browser.close();
  server.close();
}
console.log(files.join("\n"));
