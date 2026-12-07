import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { renderLoginEmail, escapeHtml, type LoginEmailLocale } from "../src/lib/email/login-email.ts";
import { CONTACT_EMAIL } from "../src/lib/contact.ts";

// Synthetic values only.
const LINK = "https://beachhero.test/auth/callback?token=synthetic-token&browser=synthetic-proof";
const CODE = "K7M2QXH9";
const render = (locale: LoginEmailLocale, overrides = {}) => renderLoginEmail({ link: LINK, code: CODE, locale, ttlMinutes: 5, ...overrides });

// Snapshots: run with UPDATE_SNAPSHOTS=1 to rewrite them after an intended change.
function matchSnapshot(name: string, actual: string) {
  const file = new URL(`./snapshots/${name}`, import.meta.url);
  if (process.env.UPDATE_SNAPSHOTS === "1" || (!existsSync(file) && !process.env.CI)) {
    mkdirSync(new URL("./snapshots/", import.meta.url), { recursive: true });
    writeFileSync(file, actual);
  }
  assert.equal(actual, readFileSync(file, "utf8"), `${name} changed; run with UPDATE_SNAPSHOTS=1 if intended`);
}

test("snapshots: English and Costa Rican Spanish, html and text", () => {
  for (const locale of ["en", "es-CR"] as const) {
    const email = render(locale);
    matchSnapshot(`login-email.${locale}.html`, email.html);
    matchSnapshot(`login-email.${locale}.txt`, email.text);
    matchSnapshot(`login-email.${locale}.subject.txt`, `${email.subject}\n`);
  }
});

test("English wording is the approved reference wording", () => {
  const { subject, html, text } = render("en");
  assert.equal(subject, "Your BeachHero login code");
  assert.match(html, /<html lang="en"/);
  for (const phrase of [
    "Your login code for BeachHero",
    "Log in to BeachHero",
    "This link and code will only be valid for the next 5 minutes. If the link does not work, you can use the login verification code directly:",
    "If you did not request this, you can ignore this email.",
    "Only type this code on beachhero.app, in the browser where you asked for it. Never share it. Ignore this email if it was not you.",
    CONTACT_EMAIL, "BeachHero",
  ]) {
    assert.ok(html.includes(phrase), `html has: ${phrase}`);
    assert.ok(text.includes(phrase), `text has: ${phrase}`);
  }
});

test("Spanish version is es-CR, formal, complete and has no English left over", () => {
  const { subject, html, text } = render("es-CR");
  assert.equal(subject, "Su código para ingresar a BeachHero");
  assert.match(html, /<html lang="es-CR"/);
  for (const phrase of [
    "Su código para ingresar a BeachHero", "Ingresar a BeachHero",
    "Este enlace y este código solo son válidos durante los próximos 5 minutos.",
    "Si usted no lo solicitó, puede ignorar este correo.", CONTACT_EMAIL,
    "Escriba este código solo en beachhero.app, en el navegador donde lo solicitó. No lo comparta con nadie. Ignore este correo si no fue usted.",
  ]) {
    assert.ok(html.includes(phrase), `html has: ${phrase}`);
    assert.ok(text.includes(phrase), `text has: ${phrase}`);
  }
  for (const english of ["login code", "Log in", "valid for the next", "you can ignore"]) {
    assert.ok(!html.includes(english) && !text.includes(english), `no English: ${english}`);
  }
});

test("the minutes come from ttlMinutes, with singular and plural", () => {
  assert.match(render("en", { ttlMinutes: 1 }).text, /next 1 minute\. /);
  assert.match(render("en", { ttlMinutes: 10 }).text, /next 10 minutes\. /);
  assert.match(render("es-CR", { ttlMinutes: 1 }).text, /próximos 1 minuto\. /);
  assert.match(render("es-CR", { ttlMinutes: 15 }).html, /próximos 15 minutos\./);
  for (const locale of ["en", "es-CR"] as const) assert.ok(!/\{ttl\}/.test(render(locale).html + render(locale).text));
});

test("the button is the only link, and it is the sign-in link with & escaped", () => {
  for (const locale of ["en", "es-CR"] as const) {
    const { html } = render(locale);
    assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]), [escapeHtml(LINK)]);
    assert.ok(html.includes("token=synthetic-token&amp;browser=synthetic-proof"));
    assert.ok(!/href="[^"]*"[^>]*>\s*<img/i.test(html), "the logo is not a link");
  }
});

test("plain text has the link and the code each on their own line, nothing else needs HTML", () => {
  for (const locale of ["en", "es-CR"] as const) {
    const lines = render(locale).text.split("\n");
    assert.ok(lines.includes(LINK));
    assert.ok(lines.includes(CODE));
    assert.ok(!/[<>]/.test(render(locale).text.replace(LINK, "")), "no markup in text");
  }
});

test("the code is one selectable monospace block shown once in the html, as given", () => {
  const { html } = render("en");
  assert.equal(html.split(CODE).length - 1, 1);
  assert.match(html, new RegExp(`class="bh-code"[^>]*font-family:ui-monospace[^>]*letter-spacing:3px[^>]*>${CODE}</td>`));
  assert.match(html, /user-select: all/);
  // Letter spacing is CSS only: the characters stay contiguous when copied.
  assert.ok(!html.includes("K 7 M"));
  // The preview line must not leak the code into an inbox list or lock screen.
  assert.ok(!/display:none[^>]*>[^<]*K7M2QXH9/.test(html));
});

test("the security line sits below the code, and the code and link never reach the subject or the hidden preview", () => {
  for (const locale of ["en", "es-CR"] as const) {
    const { subject, html, text } = render(locale);
    const security = locale === "en" ? "Only type this code on beachhero.app" : "Escriba este código solo en beachhero.app";
    assert.ok(html.indexOf(security) > html.indexOf(CODE), "html: below the code");
    assert.ok(text.indexOf(security) > text.indexOf(CODE), "text: below the code");
    assert.ok(!subject.includes(CODE) && !subject.includes("beachhero.test"), "subject carries neither code nor link");
    const hidden = [...html.matchAll(/<div style="display:none[^>]*>([^<]*)<\/div>/g)].map((match) => match[1]).join("");
    assert.ok(hidden.length > 0 && !hidden.includes(CODE) && !hidden.includes("beachhero.test") && !hidden.includes("token"), "preheader is generic");
    assert.ok(!html.slice(0, html.indexOf("<body")).includes(CODE), "head has no code");
    assert.equal(subject, locale === "en" ? "Your BeachHero login code" : "Su código para ingresar a BeachHero");
  }
});

test("safe for email clients: tables, inline css, no script, no trackers, one logo image", () => {
  for (const locale of ["en", "es-CR"] as const) {
    const { html } = render(locale);
    assert.ok(!/<script|javascript:|\son[a-z]+\s*=|<iframe|<form|<link|@import|url\(|<video|<object|<embed/i.test(html));
    assert.deepEqual([...html.matchAll(/<img\b[^>]*>/g)].map((match) => /src="([^"]*)"/.exec(match[0])?.[1]),
      ["https://beachhero.app/coastal/beachhero-logo.png"]);
    assert.ok(!/\?/.test(/<img\b[^>]*src="([^"]*)"/.exec(html)![1]), "logo URL has no query or identifier");
    assert.ok(!/<(div|p|h[2-6]|section|ul)\b/.test(html.replace(/<div style="display:none[^>]*>[^<]*<\/div>/, "")), "layout is tables");
    // One real heading for screen readers, the email's title; margins reset so it looks like the old cell text.
    const headings = [...html.matchAll(/<h1\b([^>]*)>([^<]*)<\/h1>/g)];
    assert.equal(headings.length, 1, "exactly one h1");
    assert.equal(headings[0][2], locale === "en" ? "Your login code for BeachHero" : "Su código para ingresar a BeachHero");
    assert.match(headings[0][1], /style="margin:0;padding:0;[^"]*font-size:28px;line-height:34px;font-weight:700;color:#1F323B;/);
    assert.ok((html.match(/<table\b[^>]*role="presentation"/g) ?? []).length >= 4);
    for (const tag of html.matchAll(/<table\b[^>]*>/g)) assert.match(tag[0], /role="presentation"/);
    assert.ok(!/font-face|fonts\.googleapis|woff/i.test(html), "no web fonts");
    assert.match(html, /font-family:-apple-system/);
  }
});

test("logo: Coastal file at its original proportions, alt text and an alt that still reads as the wordmark", () => {
  const { html } = render("en");
  const img = /<img\b[^>]*>/.exec(html)![0];
  assert.match(img, /alt="BeachHero"/);
  const png = readFileSync(new URL("../public/coastal/beachhero-logo.png", import.meta.url));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const shown = { w: Number(/width="(\d+)"/.exec(img)![1]), h: Number(/height="(\d+)"/.exec(img)![1]) };
  assert.ok(Math.abs(shown.w / shown.h - width / height) < 0.03, `logo ratio ${shown.w}x${shown.h} vs ${width}x${height}`);
  assert.match(img, /color:#556270/, "alt text falls back to a slate wordmark");
  assert.equal(renderLoginEmail({ link: LINK, code: CODE, locale: "en", ttlMinutes: 5, assetOrigin: "http://127.0.0.1:4000/x/y?z" })
    .html.includes('src="http://127.0.0.1:4000/coastal/beachhero-logo.png"'), true);
});

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("only Coastal colors, with accessible contrast for the button, text, code and footer", () => {
  const palette = new Set(["#FF6B6B", "#556270", "#EFF3F2", "#1F323B", "#FFFFFF"]);
  for (const locale of ["en", "es-CR"] as const) {
    const colors = new Set([...render(locale).html.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((match) => match[0].toUpperCase()));
    for (const color of colors) assert.ok(palette.has(color), `${color} is a Coastal color`);
    assert.ok(!/(?<!&)#(?:[0-9a-f]{3})\b|rgb|hsl/i.test(render(locale).html), "no other color notation");
  }
  assert.ok(contrast("#1F323B", "#FF6B6B") >= 4.5, "button text on coral");
  assert.ok(contrast("#1F323B", "#FFFFFF") >= 7, "body on card");
  assert.ok(contrast("#1F323B", "#EFF3F2") >= 7, "code on grey box");
  assert.ok(contrast("#556270", "#EFF3F2") >= 4.5, "footer on page");
  assert.ok(contrast("#556270", "#FFFFFF") >= 4.5, "logo alt wordmark on card");
  assert.ok(contrast("#EFF3F2", "#1F323B") >= 7, "dark-mode footer on dark page");
});

test("dark mode: color-scheme declared, page goes dark, card stays light so the logo is never altered", () => {
  const { html } = render("en");
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)[^}]*\.bh-page[^}]*background-color: #1F323B/s);
  assert.ok(!/prefers-color-scheme: dark\)[^@]*\.bh-card/s.test(html), "card is not recolored in dark mode");
  assert.ok(!/prefers-color-scheme: dark\)[^@]*\.bh-page td/s.test(html), "a blanket td rule would recolor the card");
  // Light is the inline default, so a client that drops <style> still gets a complete, readable email.
  assert.match(html, /<body class="bh-page" style="[^"]*background-color:#EFF3F2/);
});

test("narrow phones get smaller padding and heading", () => {
  assert.match(render("en").html, /@media \(max-width: 480px\)[^@]*\.bh-card \{ padding: 28px 22px !important; \}/s);
});

test("every input is escaped; hostile values cannot add markup", () => {
  const hostileLink = "https://beachhero.test/a?x=1&y=\"><script>alert(1)</script>&z='1'";
  const hostileCode = "<b>&\"'";
  const { html, text } = renderLoginEmail({ link: hostileLink, code: hostileCode, locale: "en", ttlMinutes: 5, assetOrigin: "https://beachhero.test\"onerror=\"x" });
  for (const raw of ["<script", "<b>", "\"><script", "onerror=\"x"]) assert.ok(!html.includes(raw), `no raw ${raw}`);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;") && html.includes("&lt;b&gt;&amp;&quot;&#39;"));
  assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].length, 1);
  // The text version is not HTML: the values stay as given.
  assert.ok(text.includes(hostileLink) && text.includes(hostileCode));
  assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
});

test("refuses values that could not be sent safely instead of guessing", () => {
  for (const link of ["", "javascript:alert(1)", "data:text/html,x", "/relative", "https://beachhero.test/a b", "https://beachhero.test/a\r\nBcc: x@y.test", "ftp://x.test/", "x".repeat(3000)]) {
    assert.throws(() => render("en", { link }), TypeError, `link ${JSON.stringify(link.slice(0, 20))}`);
  }
  for (const code of ["", "AB CD", "ABCD\nEFGH", "A".repeat(65)]) assert.throws(() => render("en", { code }), TypeError);
  for (const ttlMinutes of [0, -1, 1.5, NaN, 1441, "5"]) assert.throws(() => render("en", { ttlMinutes }), RangeError);
  assert.throws(() => render("en", { assetOrigin: "javascript:x" }), TypeError);
  // An unknown locale at runtime falls back to English rather than printing blanks.
  assert.equal(render("fr" as LoginEmailLocale).subject, "Your BeachHero login code");
});

test("rendering is pure: same input, same output; no time or randomness", () => {
  assert.deepEqual(render("en"), render("en"));
  assert.notEqual(render("en").html, render("es-CR").html);
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(render("en").html));
});
