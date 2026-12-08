import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { createTransport } from "nodemailer";
import {
  renderLoginEmail, escapeHtml, decodeLoginEmailLogo, LOGIN_EMAIL_LOGO_CID, type LoginEmailLocale,
} from "../src/lib/email/login-email.ts";
import { LOGIN_EMAIL_LOGO_PNG_BASE64 } from "../src/lib/email/login-email-logo.ts";
import { CONTACT_EMAIL } from "../src/lib/contact.ts";
import { createMailer, senderFor } from "../src/lib/better-auth/mail.ts";
import { startPlainInbox } from "./lib/plain-inbox.mts";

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
    "Copy this code into the BeachHero page where you requested it. The code expires in 5 minutes.",
    "You can also use the link below if it opens in the same browser where you requested the code.",
    "If you did not request this, you can ignore this email.",
    "Only type this code on beachhero.app. Never share it.",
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
    "Copie este código en la página de BeachHero donde lo solicitó. El código vence en 5 minutos.",
    "También puede usar el enlace de abajo si se abre en el mismo navegador donde solicitó el código.",
    "Si usted no lo solicitó, puede ignorar este correo.", CONTACT_EMAIL,
    "Escriba este código solo en beachhero.app. No lo comparta con nadie.",
  ]) {
    assert.ok(html.includes(phrase), `html has: ${phrase}`);
    assert.ok(text.includes(phrase), `text has: ${phrase}`);
  }
  for (const english of ["login code", "Log in", "valid for the next", "you can ignore"]) {
    assert.ok(!html.includes(english) && !text.includes(english), `no English: ${english}`);
  }
});

test("the minutes come from ttlMinutes, with singular and plural", () => {
  assert.match(render("en", { ttlMinutes: 1 }).text, /expires in 1 minute\./);
  assert.match(render("en", { ttlMinutes: 10 }).text, /expires in 10 minutes\./);
  assert.match(render("es-CR", { ttlMinutes: 1 }).text, /vence en 1 minuto\./);
  assert.match(render("es-CR", { ttlMinutes: 15 }).html, /vence en 15 minutos\./);
  for (const locale of ["en", "es-CR"] as const) assert.ok(!/\{ttl\}/.test(render(locale).html + render(locale).text));
});

test("the code appears before the sign-in link, with a same-browser note ahead of the link", () => {
  for (const locale of ["en", "es-CR"] as const) {
    const { html, text } = render(locale);
    assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]), [escapeHtml(LINK)]);
    assert.ok(html.includes("token=synthetic-token&amp;browser=synthetic-proof"));
    const note = locale === "en" ? "same browser where you requested the code" : "mismo navegador donde solicitó el código";
    for (const [body, link] of [[html, escapeHtml(LINK)], [text, LINK]]) {
      assert.ok(body.indexOf(note) > body.indexOf(CODE));
      assert.ok(body.indexOf(link) > body.indexOf(note));
    }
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

test("safe for email clients: tables, inline css, no script, no trackers, one inline logo and no remote file", () => {
  for (const locale of ["en", "es-CR"] as const) {
    const { html } = render(locale);
    assert.ok(!/<script|javascript:|\son[a-z]+\s*=|<iframe|<form|<link|@import|url\(|<video|<object|<embed/i.test(html));
    assert.deepEqual([...html.matchAll(/<img\b[^>]*>/g)].map((match) => /src="([^"]*)"/.exec(match[0])?.[1]),
      [`cid:${LOGIN_EMAIL_LOGO_CID}`]);
    assert.ok(!/\b(?:src|background|srcset)\s*=\s*"(?!cid:)/i.test(html), "no file is loaded from anywhere but the message");
    assert.ok(!html.includes("/coastal/"), "the hosted logo URL is gone");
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

const approvedLogo = () => readFileSync(new URL("../public/coastal/beachhero-logo.png", import.meta.url));

test("logo: the approved Coastal PNG, attached inline under one fixed Content-ID, at its original proportions", () => {
  const png = approvedLogo();
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.ok(Buffer.from(LOGIN_EMAIL_LOGO_PNG_BASE64, "base64").equals(png),
    "the bundled logo matches public/coastal/beachhero-logo.png; run scripts/generate-login-email-logo.mts");
  for (const locale of ["en", "es-CR"] as const) {
    const { html, attachments } = render(locale);
    const img = /<img\b[^>]*>/.exec(html)![0];
    assert.match(img, /alt="BeachHero"/);
    assert.match(img, new RegExp(`src="cid:${LOGIN_EMAIL_LOGO_CID}"`));
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    const shown = { w: Number(/width="(\d+)"/.exec(img)![1]), h: Number(/height="(\d+)"/.exec(img)![1]) };
    assert.ok(Math.abs(shown.w / shown.h - width / height) < 0.03, `logo ratio ${shown.w}x${shown.h} vs ${width}x${height}`);
    assert.match(img, /color:#556270/, "alt text falls back to a slate wordmark");
    assert.equal(attachments.length, 1);
    const [logo] = attachments;
    assert.deepEqual({ ...logo, content: undefined }, {
      filename: "beachhero-logo.png", content: undefined, contentType: "image/png", cid: LOGIN_EMAIL_LOGO_CID, contentDisposition: "inline",
    });
    assert.ok(logo.content.equals(png), "the attached bytes are the approved file");
    assert.ok(!/[A-Z0-9]{8}|token|beachhero\.test/.test(LOGIN_EMAIL_LOGO_CID + logo.filename), "the Content-ID and file name carry nothing personal");
  }
  // Each email gets its own copy, so a caller cannot change the next email's logo.
  render("en").attachments[0].content.fill(0);
  assert.ok(render("en").attachments[0].content.equals(png));
});

test("logo fallback: an unusable logo gives a clean text wordmark header and the email still carries everything", () => {
  assert.equal(decodeLoginEmailLogo("not base64!"), null);
  assert.equal(decodeLoginEmailLogo(""), null);
  assert.equal(decodeLoginEmailLogo(Buffer.from("GIF89a-not-a-png-but-long-enough-xx").toString("base64")), null);
  const wrongSize = Buffer.from(approvedLogo()); wrongSize.writeUInt32BE(100, 16);
  assert.equal(decodeLoginEmailLogo(wrongSize.toString("base64")), null);
  assert.ok(decodeLoginEmailLogo()?.equals(approvedLogo()));
  for (const locale of ["en", "es-CR"] as const) {
    const plain = render(locale, { logo: "text" });
    const inline = render(locale);
    assert.deepEqual(plain.attachments, []);
    assert.ok(!/<img\b/.test(plain.html) && !plain.html.includes("cid:"), "no image and no dangling reference");
    assert.match(plain.html, /<span class="bh-wordmark" style="display:block;font-family:[^"]*font-size:26px;[^"]*font-weight:700;color:#556270;">BeachHero<\/span>/);
    assert.equal(plain.text, inline.text);
    assert.equal(plain.subject, inline.subject);
    assert.equal(plain.html.replace(/<span class="bh-wordmark"[^>]*>BeachHero<\/span>/, "X"), inline.html.replace(/<img\b[^>]*>/, "X"),
      "only the header differs");
  }
});

// The parts of a raw MIME message, nested multiparts flattened, in order.
type Part = { type: string; headers: string; body: string; parents: string[] };
function mimeParts(raw: string, parents: string[] = []): Part[] {
  const split = raw.indexOf("\r\n\r\n");
  const headers = raw.slice(0, split).replace(/\r\n[ \t]+/g, " "), body = raw.slice(split + 4);
  const type = /^content-type:\s*([^;\r\n]+)/im.exec(headers)?.[1]?.trim().toLowerCase() ?? "text/plain";
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(headers)?.[1];
  if (!type.startsWith("multipart/") || !boundary) return [{ type, headers, body, parents }];
  const out: Part[] = [{ type, headers, body: "", parents }];
  for (const piece of body.split(`--${boundary}`).slice(1)) {
    if (piece.startsWith("--")) break;
    out.push(...mimeParts(piece.replace(/^\r\n/, "").replace(/\r\n$/, ""), [...parents, type]));
  }
  return out;
}
const decode = (part: Part) => /content-transfer-encoding:\s*base64/i.test(part.headers)
  ? Buffer.from(part.body.replace(/\s+/g, ""), "base64")
  : /content-transfer-encoding:\s*quoted-printable/i.test(part.headers)
    ? Buffer.from(part.body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), "latin1")
    : Buffer.from(part.body, "latin1");

// What the app hands Nodemailer (src/lib/better-auth/config.ts), built the same way.
const outgoing = (locale: LoginEmailLocale, to: string, from: string) => {
  const message = render(locale);
  return { from, to, subject: message.subject, text: message.text, html: message.html, attachments: message.attachments };
};

function checkMime(raw: string, locale: LoginEmailLocale) {
  const parts = mimeParts(raw);
  const [root] = parts;
  assert.equal(root.type, "multipart/alternative", "text and html are alternatives");
  const text = parts.filter((part) => part.type === "text/plain");
  const html = parts.filter((part) => part.type === "text/html");
  const images = parts.filter((part) => part.type.startsWith("image/"));
  assert.equal(text.length, 1, "one plain text part");
  assert.deepEqual(text[0].parents, ["multipart/alternative"], "plain text is a direct alternative, without the image");
  assert.equal(html.length, 1, "one html part");
  assert.deepEqual(html[0].parents, ["multipart/alternative", "multipart/related"], "html and logo travel together");
  assert.equal(images.length, 1, "one image");
  const [image] = images;
  assert.equal(image.type, "image/png");
  assert.deepEqual(image.parents, ["multipart/alternative", "multipart/related"]);
  assert.match(image.headers, new RegExp(`^content-id:\\s*<${LOGIN_EMAIL_LOGO_CID.replace(".", "\\.")}>\\s*$`, "im"));
  assert.match(image.headers, /^content-disposition:\s*inline(?:;|\s*$)/im);
  assert.ok(decode(image).equals(approvedLogo()), "the image part is the approved logo, byte for byte");
  const htmlBody = decode(html[0]).toString("utf8");
  const textBody = decode(text[0]).toString("utf8").replace(/\r\n/g, "\n");
  const rendered = render(locale);
  assert.equal(htmlBody.replace(/\r\n/g, "\n"), rendered.html, "html arrives as rendered");
  assert.equal(textBody, rendered.text, "text arrives as rendered");
  assert.ok(htmlBody.includes(`src="cid:${LOGIN_EMAIL_LOGO_CID}"`));
  assert.ok(!/\b(?:src|background|srcset)\s*=\s*"(?!cid:)/i.test(htmlBody) && !htmlBody.includes("/coastal/"), "no remote image");
  assert.ok(textBody.split("\n").includes(LINK) && textBody.split("\n").includes(CODE), "link and code each on their own line");
  assert.ok(!/cid:|\.png|https?:\/\/(?!beachhero\.test\/auth)/.test(textBody), "text names no image and no other URL");
  assert.ok(!/^subject:.*K7M2QXH9/im.test(raw), "the code is not in the subject");
}

test("MIME: the actual Nodemailer message has the logo inline, the text clean, EN and es-CR", async () => {
  const transport = createTransport({ streamTransport: true, buffer: true, newline: "windows" });
  for (const locale of ["en", "es-CR"] as const) {
    const info = await transport.sendMail(outgoing(locale, "reader@example.test", "BeachHero preview <signin@example.test>"));
    checkMime((info.message as Buffer).toString("latin1"), locale);
  }
});

test("MIME through the fixture mail mode: the loopback inbox receives the inline logo, EN and es-CR", async () => {
  const inbox = await startPlainInbox();
  const config = { mode: "fixture" as const, port: inbox.port };
  const mailer = createMailer(config);
  try {
    for (const [index, locale] of (["en", "es-CR"] as const).entries()) {
      await mailer.sendMail(outgoing(locale, "reader@example.test", senderFor(config)));
      const received = await inbox.waitFor("reader@example.test", index);
      assert.equal(received.subject, render(locale).subject);
      assert.equal(received.text.replace(/\r\n/g, "\n"), render(locale).text);
      checkMime(received.raw, locale);
    }
  } finally {
    mailer.close();
    await inbox.close();
  }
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

test("only Coastal colors, with accessible contrast for the link, text, code and footer", () => {
  const palette = new Set(["#FF6B6B", "#556270", "#EFF3F2", "#1F323B", "#FFFFFF"]);
  for (const locale of ["en", "es-CR"] as const) {
    const colors = new Set([...render(locale).html.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((match) => match[0].toUpperCase()));
    for (const color of colors) assert.ok(palette.has(color), `${color} is a Coastal color`);
    assert.ok(!/(?<!&)#(?:[0-9a-f]{3})\b|rgb|hsl/i.test(render(locale).html), "no other color notation");
  }
  assert.ok(contrast("#1F323B", "#FFFFFF") >= 7, "sign-in link on card");
  assert.ok(contrast("#556270", "#FFFFFF") >= 4.5, "same-browser note on card");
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
  const { html, text } = renderLoginEmail({ link: hostileLink, code: hostileCode, locale: "en", ttlMinutes: 5 });
  for (const raw of ["<script", "<b>", "\"><script"]) assert.ok(!html.includes(raw), `no raw ${raw}`);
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
  for (const logo of ["remote", "https://beachhero.app/coastal/beachhero-logo.png", null]) assert.throws(() => render("en", { logo }), TypeError);
  // An unknown locale at runtime falls back to English rather than printing blanks.
  assert.equal(render("fr" as LoginEmailLocale).subject, "Your BeachHero login code");
});

test("rendering is pure: same input, same output; no time or randomness", () => {
  assert.deepEqual(render("en"), render("en"));
  assert.notEqual(render("en").html, render("es-CR").html);
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(render("en").html));
});
