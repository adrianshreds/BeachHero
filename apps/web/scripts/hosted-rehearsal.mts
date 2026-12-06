// Run through the launcher with --hosted-checks, never against real services.
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { Server } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { Pool } from "pg";
import { fixtureDatabaseUrl, loopbackOrigin, pinnedFetch } from "./lib/integration-url-policy.mts";
import { fixtureGateway, fixtureIngress, fixturePgTls } from "./lib/hosted-transport-fixture.mts";
import { selfSignedCertificate, startSyntheticSmtp } from "./lib/synthetic-smtp.mts";
import { clipFixture, padMp4Fixture } from "./lib/clip-duration-media.mts";
import { redactSecrets, sanitizeLine } from "./lib/diagnostics.mts";
import { MAX_CLIP_BYTES } from "../src/lib/media/rules.ts";

const execute = promisify(execFile);
const internalPort = Number(process.argv[2]);
assert.ok(Number.isInteger(internalPort) && internalPort > 1024 && internalPort < 65_531,
  "Pass this rehearsal's internal Next port");
const upstream = fixtureDatabaseUrl(process.env.SUPABASE_DB_URL ?? "");
const gateway = loopbackOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
assert.ok(upstream.hostname === "127.0.0.1" && upstream.username === "postgres" && upstream.port !== "54322");
assert.ok(new URL(gateway).hostname === "127.0.0.1" && Number(new URL(gateway).port) + 1 === Number(upstream.port));
const signingKey = process.env.BEACHHERO_FIXTURE_JWT_SECRET;
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
assert.ok(signingKey && publicKey?.startsWith("sb_publishable_"));

const home = process.env.HOME;
const path = process.env.PATH;
const internal = `http://127.0.0.1:${internalPort}`;
const origin = `https://beachhero.app:${internalPort + 2}`;
const hostedGateway = `https://127.0.0.1:${internalPort + 3}`;
const hostedDbPort = internalPort + 4;
const ingressKey = randomBytes(32).toString("hex");
const syntheticPassword = randomBytes(32).toString("hex");
const smtpPassword = randomBytes(32).toString("hex");
const role = "bh_better_auth_app";
const directory = await mkdtemp(join(tmpdir(), "beachhero-hosted-rehearsal-"));
const web = process.cwd();
const certificate = selfSignedCertificate("IP:127.0.0.1,DNS:beachhero.app");
const caFile = join(certificate.dir, "cert.pem");
const tls = { key: certificate.key, cert: certificate.cert };
const spki = createHash("sha256").update(
  new X509Certificate(certificate.cert).publicKey.export({ format: "der", type: "spki" }),
).digest("base64");
const pool = new Pool({ connectionString: upstream.href });
const servers: Server[] = [];
const appErrors: string[] = [];
let app: ChildProcess | undefined;
let browser: Browser | undefined;
let smtp: Awaited<ReturnType<typeof startSyntheticSmtp>> | undefined;
let phase = "initialize disposable stack";
const controller = new AbortController();
const stop = () => { controller.abort(); app?.kill("SIGTERM"); };
process.once("SIGTERM", stop);
process.once("SIGINT", stop);

try {
  const { rows: [{ fresh }] } = await pool.query(`select
    to_regnamespace('better_auth') is null
    and not exists (select from auth.users)
    and not exists (select from public.media)
    and not exists (select from beachhero_private.hosted_identity_gateway) as fresh`);
  assert.equal(fresh, true, "Hosted rehearsal requires a fresh launcher-owned database");
  const transport = await fixtureGateway({
    tls, port: internalPort + 3, internal: gateway, issuer: origin, audience: hostedGateway,
    appInternal: internal, signingKey, ingressKey,
  });
  servers.push(transport.server, await fixturePgTls(tls, hostedDbPort, Number(upstream.port)),
    await fixtureIngress(tls, internalPort + 2, internal, ingressKey, new URL(origin).host));
  smtp = await startSyntheticSmtp({ mode: "starttls", user: "smtp-fixture", pass: smtpPassword });
  await pool.query(`create role ${role} login nobypassrls password '${syntheticPassword}';
    create schema better_auth;
    grant usage, create on schema better_auth to ${role};
    grant beachhero_identity_bridge, beachhero_clip_verifier, beachhero_profile_avatar_writer to ${role};`);
  await pool.query("insert into beachhero_private.hosted_identity_gateway(issuer, audience) values ($1,$2)",
    [origin, hostedGateway]);
  const db = new URL(upstream);
  db.username = role;
  db.password = syntheticPassword;
  db.port = String(hostedDbPort);
  const baseEnv = {
    PATH: path, NODE_EXTRA_CA_CERTS: caFile, NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: hostedGateway, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey,
  };
  const appEnv = {
    ...baseEnv, BEACHHERO_DEPLOYMENT: "hosted", APP_ORIGIN: origin, BEACHHERO_OIDC_ISSUER: origin,
    BEACHHERO_AUTH_DB_URL: db.href, BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
    BEACHHERO_INGRESS_KEY: ingressKey, BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: "127.0.0.1",
    BEACHHERO_SMTP_PORT: String(smtp.port), BEACHHERO_SMTP_CA_FILE: smtp.caFile, BEACHHERO_SMTP_USER: "smtp-fixture",
    BEACHHERO_SMTP_PASS: smtpPassword, BEACHHERO_MAIL_FROM: "sender@hosted.invalid",
  };

  redactSecrets(syntheticPassword, smtpPassword, db.href, ingressKey, appEnv.BETTER_AUTH_SECRET, signingKey);
  phase = "prepare hosted identity through verified PostgreSQL TLS";
  const run = (args: string[], env: NodeJS.ProcessEnv) => execute(process.execPath, args, {
    env, cwd: web, signal: controller.signal, timeout: 240_000, maxBuffer: 4 * 1024 * 1024,
  });
  await run(["--experimental-strip-types", "scripts/prepare-hosted-identity.mts", "--apply"], appEnv);
  await pool.query(`revoke create on schema better_auth from ${role}`);
  phase = "build and start hosted app";
  const next = join(web, "node_modules/next/dist/bin/next");
  await run([next, "build"], baseEnv);
  app = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(internalPort)],
    { env: appEnv, cwd: web, stdio: ["ignore", "ignore", "pipe"] });
  app.stderr?.on("data", (value: Buffer) => {
    appErrors.push(...value.toString().trim().split("\n").map(sanitizeLine).slice(-8));
    if (appErrors.length > 8) appErrors.splice(0, appErrors.length - 8);
  });
  for (let attempt = 0; ; attempt++) {
    assert.ok(app.exitCode === null && attempt < 80 && !controller.signal.aborted, "The hosted app did not become ready");
    const response = await pinnedFetch(internal)("/login", { headers: {
      "x-beachhero-ingress-key": ingressKey, "x-beachhero-client-ip": "127.0.0.1",
    }, signal: AbortSignal.timeout(2_000) }).catch(() => null);
    await response?.body?.cancel();
    if (response?.ok) break;
    await delay(250);
  }
  const bypass = await pinnedFetch(internal)("/login", {
    headers: { "x-forwarded-for": "192.0.2.3", "x-beachhero-client-ip": "192.0.2.3" },
  });
  assert.equal(bypass.status, 403, "Direct traffic bypassed trusted ingress");
  await bypass.body?.cancel();

  phase = "discover issuer and open public signup over HTTPS";
  browser = await chromium.launch({ channel: "chromium", env: { PATH: path, HOME: home }, args: [
    "--no-proxy-server", "--host-resolver-rules=MAP beachhero.app 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost",
    `--ignore-certificate-errors-spki-list=${spki}`,
  ] });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const guestContext = await browser.newContext();
  const page = await context.newPage();
  const guest = await guestContext.newPage();
  for (const actor of [page, guest]) actor.setDefaultTimeout(15_000);
  const discovery = await guest.goto(origin + "/.well-known/openid-configuration");
  assert.ok(discovery?.ok());
  assert.equal((await discovery.json()).issuer, origin);
  assert.ok((await guest.goto(origin + "/"))?.ok());
  assert.ok((await guest.goto(origin + "/gallery"))?.ok());

  const ownerMail = `photographer-${randomUUID()}@hosted.invalid`;
  const emailRequest = async (actor: Page, address: string, nextPath: string) => {
    await actor.goto(origin + "/login?next=" + encodeURIComponent(nextPath));
    const form = actor.getByRole("form", { name: "Sign in with an email link" });
    await form.getByLabel("Email", { exact: true }).fill(address);
    await form.getByRole("button", { name: "Send sign-in link" }).click();
    await form.getByRole("status").filter({ hasText: "Check your email" }).waitFor();
  };
  const firstMail = smtp.messages.length;
  await emailRequest(page, ownerMail, "/settings");
  assert.equal(smtp.messages.length, firstMail + 1, "The public signup recipient did not receive exactly one synthetic message");
  const link = /https?:\/\/\S+\/auth\/callback\?\S+/.exec(smtp.messages.at(-1)?.text ?? "")?.[0];
  assert.ok(link && new URL(link).origin === origin, "Sign-in link did not match the production-mode origin");
  assert.ok((await context.cookies()).find((cookie) => cookie.name === "bh-link-intent")?.secure,
    "Email intent cookie must require HTTPS");
  await guest.goto(link);
  await guest.getByText(/This sign-in link is expired or invalid/).waitFor();
  await page.goto(link);
  await page.waitForURL(origin + "/settings");
  await page.getByRole("heading", { name: "Public profile" }).waitFor();
  const username = `synthetic_${randomBytes(6).toString("hex")}`;
  await page.locator("[name=username]").fill(username);
  await page.locator("[name=bio]").fill("Synthetic profile for production rehearsal");
  await page.getByRole("button", { name: "Save profile", exact: true }).click();
  await page.getByRole("link", { name: "View public profile" }).waitFor();
  assert.ok((await guest.goto(origin + "/u/" + username))?.ok());
  await guest.getByRole("heading", { name: `@${username}`, exact: true }).waitFor();
  console.log("PASS HTTPS discovery, protected ingress, public SMTP signup, same-browser return and public profile");

  phase = "publish exact 150 MB and reject one byte over";
  const fixture = clipFixture(directory, { name: "production-clip", ext: "mp4", seconds: 20, audioSeconds: 20 });
  const over = join(directory, "over-production-limit.mp4");
  await copyFile(fixture, over);
  await padMp4Fixture(fixture, MAX_CLIP_BYTES);
  await padMp4Fixture(over, MAX_CLIP_BYTES + 1);
  await page.goto(origin + "/upload");
  // Stream a valid file one byte over the limit without a second large copy
  // inside Chromium. The in-browser path below still sends the exact-size file.
  const cookieHeader = (await context.cookies(origin)).map(({ name, value }) => `${name}=${value}`).join("; ");
  const oversized = await new Promise<number>((resolve, reject) => {
    const request = httpsRequest({
      method: "PUT", host: "127.0.0.1", port: internalPort + 2, servername: "beachhero.app",
      ca: certificate.cert, path: "/api/upload/" + randomUUID(), headers: {
        Host: new URL(origin).host, Cookie: cookieHeader, Origin: origin,
        "Content-Type": "video/mp4", "Content-Length": String(MAX_CLIP_BYTES + 1),
      },
    }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
    const file = createReadStream(over);
    request.once("error", reject);
    request.once("close", () => file.destroy());
    file.once("error", reject);
    request.setTimeout(20_000, () => request.destroy(new Error("Oversize request did not finish")));
    file.pipe(request);
  });
  assert.equal(oversized, 413);
  await page.getByRole("combobox", { name: "Beach", exact: true }).selectOption("pavones");
  await page.getByLabel("Date you shot it").fill("2025-12-04");
  await page.getByLabel("Photo or short clip").setInputFiles(fixture);
  const uploaded = page.waitForResponse((response) => response.request().method() === "PUT" &&
    new URL(response.url()).pathname.startsWith("/api/upload/"), { timeout: 70_000 });
  await page.getByRole("button", { name: "Upload and publish" }).click();
  assert.equal((await uploaded).status(), 204, "The full-size synthetic upload was refused");
  const published = page.getByRole("link", { name: "View it" });
  await published.waitFor({ timeout: 90_000 });
  const detail = await published.getAttribute("href");
  assert.ok(detail?.startsWith("/media/"));
  const mediaId = detail!.split("/").at(-1);
  const { rows: [rendition] } = await pool.query(`select m.byte_size as original_size, m.storage_path as original_path,
    r.byte_size as public_size, r.storage_path as public_path from public.media m
    join beachhero_private.media_renditions r on r.media_id=m.id where m.id=$1`, [mediaId]);
  assert.equal(Number(rendition?.original_size), MAX_CLIP_BYTES);
  assert.ok(Number(rendition?.public_size) > 0 && Number(rendition.public_size) < MAX_CLIP_BYTES);
  assert.notEqual(rendition.original_path, rendition.public_path);
  const forbidden = await pinnedFetch(gateway)("/storage/v1/object/authenticated/media/" + rendition.original_path,
    { headers: { apikey: publicKey } });
  assert.ok(!forbidden.ok, "The original could be read with the public key");
  await forbidden.body?.cancel();

  phase = "guest range playback and authenticated download";
  assert.ok((await guest.goto(origin + detail))?.ok());
  const media = `/api/media/${mediaId}`;
  const range = await guest.evaluate(async (url) => {
    const response = await fetch(url, { headers: { Range: "bytes=0-1023" } });
    return [response.status, (await response.arrayBuffer()).byteLength];
  }, media);
  assert.deepEqual(range, [206, 1024]);
  await guest.locator("video").evaluate((video: HTMLVideoElement) => { video.muted = true; return video.play(); });
  await guest.waitForFunction(() => (document.querySelector("video")?.currentTime ?? 0) > 0.2);
  await page.goto(origin + detail);
  const download = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return [response.status, response.headers.get("content-disposition"), (await response.arrayBuffer()).byteLength];
  }, media + "?download=1");
  assert.deepEqual(download, [200, `attachment; filename="beachhero-${mediaId}.mp4"`, Number(rendition.public_size)]);
  assert.deepEqual([...transport.roles].sort(), ["authenticated", "beachhero_media_reader"]);
  assert.equal(smtp.plaintextAttempts, 0);
  console.log("PASS exact 150,000,000-byte publication, one-byte rejection, private original, guest playback/range and sanitized signed-in download");

  phase = "repeat sign-in";
  await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
  await emailRequest(page, ownerMail, "/settings");
  const secondLink = /https?:\/\/\S+\/auth\/callback\?\S+/.exec(smtp.messages.at(-1)?.text ?? "")?.[0];
  assert.ok(secondLink && secondLink !== link && new URL(secondLink).origin === origin);
  await page.goto(secondLink);
  await page.waitForURL(origin + "/settings");
  assert.equal(await page.locator("[name=username]").inputValue(), username, "Repeat sign-in did not reach the same profile");
  console.log("PASS sign-out and repeat sign-in preserve the same account");
  phase = "Better Auth password setup and sign-in with the native password hook off";
  const proof = page.getByRole("form", { name: "Verify email for password setup" });
  await proof.getByRole("button", { name: "Send verification link" }).click();
  await proof.getByRole("status").filter({ hasText: "Check your email" }).waitFor();
  const verificationLink = /https?:\/\/\S+\/auth\/callback\?\S+/.exec(smtp.messages.at(-1)?.text ?? "")?.[0];
  assert.ok(verificationLink && new URL(verificationLink).searchParams.has("settings"));
  await page.goto(verificationLink);
  const password = "Synthetic1-" + randomBytes(16).toString("hex");
  redactSecrets(password);
  const setup = page.getByRole("form", { name: "Set a password" });
  await setup.getByLabel("New password", { exact: true }).fill(password);
  await setup.getByLabel("Confirm password", { exact: true }).fill(password);
  await setup.getByRole("button", { name: "Enable password sign-in" }).click();
  await page.getByRole("status").filter({ hasText: "Password sign-in is enabled." }).waitFor();
  await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
  await page.goto(origin + "/login?next=%2Fsettings");
  await page.getByText("Use a password", { exact: true }).click();
  const passwordForm = page.getByRole("form", { name: "Sign in with a password" });
  await passwordForm.getByLabel("Email", { exact: true }).fill(ownerMail);
  await passwordForm.getByLabel("Password", { exact: true }).fill(password);
  await passwordForm.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(origin + "/settings");
  console.log("PASS password setup and sign-in with the Supabase Password Verification Attempt hook disabled");
  phase = "public mail throttling";
  const budgetAddress = `budget-${randomUUID()}@hosted.invalid`;
  const before = smtp.messages.length;
  await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
  for (let attempt = 0; attempt < 7; attempt++) await emailRequest(page, budgetAddress, "/upload");
  assert.equal(smtp.messages.length, before + 6, "Exactly six attempts reached SMTP for one recipient");
  assert.equal((await pool.query("select count(*) from better_auth.auth_budget where bucket like 'mail:client:%'")).rows[0].count, "1",
    "The proxy did not use one attributable client allowance for this peer");
  console.log("PASS public recipient and authenticated ingress client throttles");
} catch (error) {
  process.exitCode = 1;
  const errorCode = typeof error === "object" && error && "code" in error ? String(error.code) : "none";
  console.error(`FAIL ${phase} (${errorCode}, ${error instanceof Error ? error.name : "unknown"})`);
  const diagnostic = error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" ? error.stderr
    : error instanceof Error ? error.message : "";
  for (const line of [...diagnostic.split("Browser logs:")[0].split("\n"), ...appErrors].slice(0, 16)) {
    console.error(sanitizeLine(line.replace(/\/auth\/callback\?\S+/g, "/auth/callback?[redacted]")));
  }
} finally {
  process.off("SIGTERM", stop);
  process.off("SIGINT", stop);
  await browser?.close();
  if (app && app.exitCode === null && app.signalCode === null) {
    const closed = new Promise<void>((resolve) => app?.once("exit", () => resolve()));
    app.kill("SIGTERM");
    await closed;
  }
  await pool.end();
  await smtp?.close();
  await Promise.all(servers.reverse().map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  await rm(certificate.dir, { recursive: true, force: true });
  await rm(directory, { recursive: true, force: true });
}
