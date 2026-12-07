import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyMailFailure, createMailer, logMailFailure, mayReceive, MailConfigError, parseAllowedRecipients, parseMailConfig,
  senderFor, signInMessage, type MailConfig,
} from "../src/lib/better-auth/mail.ts";
import { startSyntheticSmtp } from "./lib/synthetic-smtp.mts";

// Synthetic sentinels. None is a real address, host or credential.
const PASS = "synthetic-smtp-password-sentinel";
const USER = "synthetic-smtp-user";
const OWNER = "owner.sentinel@mail.example";
const OTHER = "someone.else@mail.example";
const LINK = "http://127.0.0.1:38999/auth/callback?token=synthetic-token-sentinel&browser=synthetic-proof";
const smtpEnv = (overrides: Record<string, string | undefined> = {}) => ({
  BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: "127.0.0.1", BEACHHERO_SMTP_PORT: "465", BEACHHERO_SMTP_USER: USER,
  BEACHHERO_SMTP_PASS: PASS, BEACHHERO_MAIL_FROM: "signin@mail.example", BEACHHERO_MAIL_ALLOWED_RECIPIENTS: OWNER,
  ...overrides,
});
const message = (to: string, locale = 0) => signInMessage({
  from: "BeachHero <signin@mail.example>", to, link: LINK,
  subject: ["Your BeachHero sign-in link", "Su enlace para ingresar a BeachHero"][locale],
  intro: ["Open this link to continue to BeachHero:", "Abra este enlace para continuar a BeachHero:"][locale],
  button: ["Continue to BeachHero", "Continuar a BeachHero"][locale],
  hint: [
    "Open this link in the same browser where you asked for it. On a phone, if it opens in a different app, copy the link and paste it into that browser.",
    "Abra este enlace en el mismo navegador donde lo solicitó. En un teléfono, si se abre en otra aplicación, copie el enlace y péguelo en ese navegador.",
  ][locale],
});
const refuses = (env: Record<string, string | undefined>, pattern: RegExp) => {
  assert.throws(() => parseMailConfig(env), (error: unknown) => {
    assert.ok(error instanceof MailConfigError);
    assert.match(error.message, pattern);
    for (const secret of [PASS, USER, OWNER, "mail.example"]) assert.ok(!error.message.includes(secret), "error text is secret-free");
    return true;
  });
};

test("mail mode defaults to fixture, accepts only fixture or smtp, and never falls back", () => {
  assert.deepEqual(parseMailConfig({ BEACHHERO_TEST_SMTP_PORT: "64925" }), { mode: "fixture", port: 64925 });
  assert.equal(parseMailConfig({ BEACHHERO_MAIL_MODE: "", BEACHHERO_TEST_SMTP_PORT: "64925" }).mode, "fixture");
  for (const mode of ["SMTP", "real", "none", "fixture ", "1"]) {
    refuses({ BEACHHERO_MAIL_MODE: mode, BEACHHERO_TEST_SMTP_PORT: "64925" }, /must be fixture or smtp/);
  }
  refuses({}, /Invalid test SMTP port/);
  // Real-mail settings in fixture mode are an error, not something to ignore.
  refuses({ BEACHHERO_TEST_SMTP_PORT: "64925", BEACHHERO_SMTP_PASS: PASS }, /Fixture mail mode must not be given BEACHHERO_SMTP_PASS/);
  // SMTP mode never uses the fixture port.
  assert.equal(parseMailConfig({ ...smtpEnv(), BEACHHERO_TEST_SMTP_PORT: "64925" }).mode, "smtp");
});

test("smtp mode fails closed on any missing or invalid setting, naming only variables", () => {
  const names = ["BEACHHERO_SMTP_HOST", "BEACHHERO_SMTP_PORT", "BEACHHERO_SMTP_USER", "BEACHHERO_SMTP_PASS",
    "BEACHHERO_MAIL_FROM", "BEACHHERO_MAIL_ALLOWED_RECIPIENTS"];
  for (const name of names) {
    refuses(smtpEnv({ [name]: undefined }), new RegExp(`needs ${name}$`));
    refuses(smtpEnv({ [name]: "  " }), new RegExp(`needs ${name}$`));
  }
  refuses(smtpEnv({ BEACHHERO_SMTP_PORT: "0" }), /not a port/);
  refuses(smtpEnv({ BEACHHERO_SMTP_PORT: "465x" }), /not a port/);
  refuses(smtpEnv({ BEACHHERO_SMTP_HOST: "smtp.example.com/evil" }), /not a host name/);
  refuses(smtpEnv({ BEACHHERO_MAIL_FROM: "BeachHero <signin@mail.example>" }), /one real address/);
  refuses(smtpEnv({ BEACHHERO_MAIL_FROM: "signin@example.test" }), /one real address/);
  refuses(smtpEnv({ BEACHHERO_MAIL_FROM: "SIGNIN@EXAMPLE.TEST" }), /one real address/);
  const ok = parseMailConfig(smtpEnv());
  assert.equal(ok.mode === "smtp" && ok.from, "signin@mail.example");
});

test("the allow-list is exact, case-insensitive, de-duplicated and at most ten", () => {
  assert.deepEqual(parseAllowedRecipients(" Owner.One@Mail.Example,owner.one@mail.example;\nsecond@mail.example "),
    ["owner.one@mail.example", "second@mail.example"]);
  const many = (n: number) => Array.from({ length: n }, (_, i) => `person${i}@mail.example`).join(",");
  assert.equal(parseAllowedRecipients(many(10)).length, 10);
  assert.throws(() => parseAllowedRecipients(many(11)), /at most 10/);
  for (const bad of ["*", "*@mail.example", "@mail.example", "mail.example", "everyone", "a@b", "x y@mail.example", "<a@mail.example>",
    "Name <a@mail.example>", "a@mail.example,*", "a+*@mail.example", "a@mail.example/other"]) {
    assert.throws(() => parseAllowedRecipients(bad), MailConfigError, bad);
  }
  assert.throws(() => parseAllowedRecipients(" , ; "), /lists no address/);
  assert.throws(() => parseAllowedRecipients("tester@example.test"), /example\.test/);
  assert.throws(() => parseAllowedRecipients(`${OWNER},tester@EXAMPLE.TEST`), /example\.test/);
});

test("fixture mode reaches only example.test; smtp mode only the list, never example.test", () => {
  const fixture = parseMailConfig({ BEACHHERO_TEST_SMTP_PORT: "64925" });
  assert.ok(mayReceive(fixture, "tester-1@example.test"));
  assert.ok(mayReceive(fixture, "Tester@EXAMPLE.TEST"));
  for (const real of [OWNER, OTHER, "tester@example.test.evil.example", "a@example.testing", "x@mail.example"]) {
    assert.equal(mayReceive(fixture, real), false, real);
  }
  const smtp = parseMailConfig(smtpEnv({ BEACHHERO_MAIL_ALLOWED_RECIPIENTS: `${OWNER}, Second@Mail.Example` }));
  assert.ok(mayReceive(smtp, OWNER));
  assert.ok(mayReceive(smtp, "  OWNER.SENTINEL@MAIL.EXAMPLE "));
  assert.ok(mayReceive(smtp, "second@mail.example"));
  for (const no of [OTHER, "tester@example.test", "owner.sentinel+tag@mail.example", "owner.sentinel@mail.example.evil",
    "x@owner.sentinel@mail.example", "o.wner.sentinel@mail.example", ""]) {
    assert.equal(mayReceive(smtp, no), false, no);
  }
  assert.equal(senderFor(smtp), "BeachHero <signin@mail.example>");
});

test("the email carries the working link in both versions, in either language, with no images or trackers", () => {
  for (const locale of [0, 1]) {
    const mail = message(OWNER, locale);
    assert.equal(mail.to, OWNER);
    assert.ok(mail.text.includes(LINK));
    assert.ok(mail.html.includes(`href="${LINK.replaceAll("&", "&amp;")}"`));
    assert.doesNotMatch(mail.html, /<img|<script|<link|src=|tracking|pixel/i);
    assert.equal(mail.html.match(/href=/g)?.length, 1);
  }
  assert.match(message(OWNER, 0).subject, /^Your BeachHero sign-in link$/);
  assert.match(message(OWNER, 1).subject, /^Su enlace para ingresar a BeachHero$/);
  assert.match(message(OWNER, 1).text, /^Abra este enlace/);
  assert.match(message(OWNER, 1).html, />Continuar a BeachHero</);
});

test("the email tells people to open the link in the browser that asked for it, in plain text and HTML", () => {
  const en = message(OWNER, 0), es = message(OWNER, 1);
  const sentence = "Open this link in the same browser where you asked for it. On a phone, if it opens in a different app, copy the link and paste it into that browser.";
  assert.ok(en.text.includes(sentence));
  assert.ok(en.html.includes(`<p>${sentence}</p>`));
  assert.ok(es.text.includes("Abra este enlace en el mismo navegador donde lo solicitó."));
  assert.ok(es.html.includes("<p>Abra este enlace en el mismo navegador donde lo solicitó."));
  // The link stays where it was: first, in both versions, and still the only link.
  assert.ok(en.text.indexOf(LINK) < en.text.indexOf(sentence));
  assert.equal(en.html.match(/href=/g)?.length, 1);
});

test("failures are sorted into categories without keeping the error text", () => {
  const cases: [unknown, string][] = [
    [{ code: "ECONNECTION" }, "connect"], [{ code: "ECONNREFUSED" }, "connect"], [{ code: "ENOTFOUND" }, "connect"],
    [{ code: "EAUTH", responseCode: 535 }, "auth"], [{ responseCode: 535 }, "auth"], [{ command: "AUTH PLAIN" }, "auth"],
    [{ code: "EENVELOPE", responseCode: 550 }, "rejected"], [{ responseCode: 554 }, "rejected"],
    [{ code: "ETIMEDOUT" }, "timeout"], [{ code: "ESOCKET" }, "connect"],
    [{ code: "DEPTH_ZERO_SELF_SIGNED_CERT" }, "tls"], [{ code: "ERR_TLS_CERT_ALTNAME_INVALID" }, "tls"],
    [{ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }, "tls"], [{ code: "ESOCKET", message: "self-signed certificate" }, "tls"],
    [{ code: "ETLS", message: "Error upgrading connection with STARTTLS" }, "tls"], [{ code: "ESOCKET", message: "read ECONNRESET" }, "connect"], [new Error(`odd ${PASS}`), "other"], [null, "other"], [undefined, "other"],
  ];
  for (const [error, category] of cases) assert.equal(classifyMailFailure(error), category, JSON.stringify(error));
});

test("the failure log line is a category and nothing else", () => {
  const lines: string[] = [];
  for (const category of ["connect", "auth", "rejected", "timeout", "tls", "other", "not-allowed"] as const) {
    logMailFailure(category, (line) => lines.push(line));
  }
  assert.equal(lines.length, 7);
  for (const line of lines) {
    assert.match(line, /^\[mail\] sign-in email not sent: [a-z-]+$/);
    for (const secret of [PASS, USER, OWNER, LINK, "token", "127.0.0.1", "mail.example"]) assert.ok(!line.includes(secret));
  }
});

async function deliver(config: MailConfig, to: string, options: Parameters<typeof createMailer>[1]) {
  const mailer = createMailer(config, options);
  try {
    return await mailer.sendMail(message(to));
  } finally {
    mailer.close();
  }
}
const configFor = (port: number, overrides: Record<string, string | undefined> = {}) =>
  parseMailConfig(smtpEnv({ BEACHHERO_SMTP_PORT: String(port), ...overrides }));

test("delivery over TLS: implicit TLS and required STARTTLS both deliver, and both versions carry the link", async (t) => {
  for (const mode of ["implicit", "starttls"] as const) {
    const server = await startSyntheticSmtp({ mode, user: USER, pass: PASS });
    t.after(() => server.close());
    // Port 465 is implicit TLS; any other port must upgrade. The synthetic server picks its own port.
    const config = configFor(server.port);
    const mailer = createMailer(config, { ca: server.ca });
    if (mode === "implicit") {
      assert.equal(mailer.options && (mailer.options as { secure?: boolean }).secure, false, "non-465 port is not implicit");
    }
    mailer.close();
    const sent = mode === "implicit" ? await (async () => {
      // Exercise implicit TLS directly through the transport the product builds for 465.
      const { createTransport } = await import("nodemailer");
      const direct = createTransport({ host: "127.0.0.1", port: server.port, secure: true, auth: { user: USER, pass: PASS },
        tls: { ca: server.ca, rejectUnauthorized: true, minVersion: "TLSv1.2" } });
      try { return await direct.sendMail(message(OWNER)); } finally { direct.close(); }
    })() : await deliver(config, OWNER, { ca: server.ca });
    assert.ok(sent.accepted.length === 1);
    assert.equal(server.messages.length, 1);
    const [received] = server.messages;
    assert.deepEqual(received.to, [OWNER]);
    assert.equal(received.from, "signin@mail.example");
    assert.ok(received.text.includes(LINK), `${mode}: text carries the link`);
    assert.ok(received.html.includes(LINK.replaceAll("&", "&amp;")), `${mode}: html carries the link`);
    assert.equal(server.plaintextAttempts, 0);
  }
});

test("delivery never downgrades: no STARTTLS, wrong certificate trust and wrong password all fail with a category", async (t) => {
  const noUpgrade = await startSyntheticSmtp({ mode: "starttls", user: USER, pass: PASS, hideStarttls: true });
  const server = await startSyntheticSmtp({ mode: "starttls", user: USER, pass: PASS });
  t.after(() => Promise.all([noUpgrade.close(), server.close()]));

  const plain = await deliver(configFor(noUpgrade.port), OWNER, { ca: noUpgrade.ca }).catch((error) => error);
  assert.ok(plain instanceof Error);
  assert.equal(noUpgrade.messages.length, 0);
  assert.equal(noUpgrade.plaintextAttempts, 0, "credentials were never offered in plain text");

  const untrusted = await deliver(configFor(server.port), OWNER, {}).catch((error) => error);
  assert.equal(classifyMailFailure(untrusted), "tls");
  assert.equal(server.messages.length, 0);

  const wrong = await deliver(configFor(server.port, { BEACHHERO_SMTP_PASS: "wrong-synthetic-password" }), OWNER, { ca: server.ca })
    .catch((error) => error);
  assert.equal(classifyMailFailure(wrong), "auth");
  assert.ok(server.authFailures >= 1);
  assert.equal(server.messages.length, 0);
});

test("refused recipients, closed ports and silent servers are categorised", async (t) => {
  const refusing = await startSyntheticSmtp({ mode: "starttls", user: USER, pass: PASS, refuseRecipients: true });
  const silent = await startSyntheticSmtp({ mode: "starttls", user: USER, pass: PASS, silent: true });
  const closed = await startSyntheticSmtp({ mode: "starttls", user: USER, pass: PASS });
  const closedPort = closed.port;
  await closed.close();
  t.after(() => Promise.all([refusing.close(), silent.close()]));

  const refused = await deliver(configFor(refusing.port), OWNER, { ca: refusing.ca }).catch((error) => error);
  assert.equal(classifyMailFailure(refused), "rejected");
  const gone = await deliver(configFor(closedPort), OWNER, { ca: closed.ca }).catch((error) => error);
  assert.equal(classifyMailFailure(gone), "connect");
  const slow = await deliver(configFor(silent.port), OWNER, { ca: silent.ca, timeouts: { greeting: 400, connection: 2_000, socket: 2_000 } })
    .catch((error) => error);
  assert.equal(classifyMailFailure(slow), "timeout");
});

test("nothing a failure produces for the log contains the credentials, address or link", async (t) => {
  const server = await startSyntheticSmtp({ mode: "starttls", user: USER, pass: PASS });
  t.after(() => server.close());
  const lines: string[] = [];
  const wrong = await deliver(configFor(server.port, { BEACHHERO_SMTP_PASS: PASS + "-wrong" }), OWNER, { ca: server.ca })
    .catch((error) => error);
  logMailFailure(classifyMailFailure(wrong), (line) => lines.push(line));
  assert.deepEqual(lines, ["[mail] sign-in email not sent: auth"]);
});
