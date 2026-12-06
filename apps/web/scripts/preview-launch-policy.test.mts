import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import {
  assertCleanParent, assertLoopbackBindings, assertLoopbackNetwork, assertNoNextEnvFiles, childEnvironment,
  previewPorts, previewSupabaseConfig,
} from "./lib/preview-launch-policy.mts";

import { MAIL_ENV_KEYS } from "../src/lib/better-auth/mail.ts";

const sentinel = "harmless-local-test-sentinel";
const publicConfig = { NEXT_PUBLIC_SUPABASE_URL: sentinel, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: sentinel };
const sharedConfig = { BEACHHERO_OIDC_ISSUER: sentinel, BEACHHERO_TOKEN_BRIDGE_ORIGIN: sentinel };
const readerConfig = { BEACHHERO_TOKEN_BRIDGE_KEY: sentinel, BEACHHERO_READER_CLIENT_ID: sentinel };
const appConfig = {
  ...publicConfig, ...sharedConfig, ...readerConfig, APP_ORIGIN: sentinel, BEACHHERO_AUTH_DB_URL: sentinel,
  BETTER_AUTH_SECRET: sentinel, BEACHHERO_TEST_SMTP_PORT: sentinel, BEACHHERO_READER_CLIENT_SECRET: sentinel,
};

test("preview launch rejects operator credentials before running local tooling", () => {
  const path = process.env.PATH ?? "/usr/bin:/bin";
  for (const key of ["SUPABASE_DB_URL", "SUPABASE_SERVICE_ROLE_KEY", "BEACHHERO_LOCAL_JWT_SECRET", "JWT_SECRET", "PGPASSWORD"]) {
    assert.throws(() => assertCleanParent(["PATH", key]), /without operator credentials/);
  }
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", new URL("./launch-better-auth-preview.mts", import.meta.url).pathname,
  ], { encoding: "utf8", env: { PATH: path, SUPABASE_DB_URL: sentinel } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /without operator credentials/);
  assert.equal(result.stdout, "");
  assert.ok(!result.stderr.includes(sentinel));
});

test("preview launch rejects the inherited NODE_DEBUG name before starting tooling", () => {
  assert.throws(() => assertCleanParent(["PATH", "NODE_DEBUG"]), /Unset NODE_DEBUG/);
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", new URL("./launch-better-auth-preview.mts", import.meta.url).pathname,
  ], { encoding: "utf8", env: { PATH: "/nonexistent", NODE_DEBUG: sentinel } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unset NODE_DEBUG before starting the local preview/);
  assert.equal(result.stdout, "");
});

test("the build, fixture setup, app and bridge receive only their own variables", () => {
  const path = "/usr/bin:/bin";
  const build = childEnvironment("build", publicConfig, path);
  assert.deepEqual(build, { ...publicConfig, PATH: path, NEXT_TELEMETRY_DISABLED: "1" });
  const setupConfig = { ...publicConfig, ...sharedConfig, APP_ORIGIN: sentinel, BEACHHERO_TEST_SMTP_PORT: sentinel, SUPABASE_DB_URL: sentinel };
  const setup = childEnvironment("setup", setupConfig, path);
  assert.deepEqual(setup, { ...setupConfig, PATH: path });

  const app = childEnvironment("app", appConfig, path);
  const bridgeConfig = { ...sharedConfig, ...readerConfig, BEACHHERO_LOCAL_JWT_SECRET: sentinel };
  const bridge = childEnvironment("bridge", bridgeConfig, path);
  assert.deepEqual(app, { ...appConfig, PATH: path, NEXT_TELEMETRY_DISABLED: "1" });
  assert.deepEqual(bridge, { ...bridgeConfig, PATH: path });
  for (const key of ["SUPABASE_DB_URL", "SUPABASE_SERVICE_ROLE_KEY", "BEACHHERO_LOCAL_JWT_SECRET", "NODE_OPTIONS"]) {
    assert.throws(() => childEnvironment("app", { ...appConfig, [key]: sentinel }, path), /Unexpected or missing app/);
  }
  assert.throws(() => childEnvironment("bridge", { ...bridgeConfig, BEACHHERO_AUTH_DB_URL: sentinel }, path), /Unexpected or missing bridge/);
  assert.throws(() => childEnvironment("build", { ...publicConfig, BETTER_AUTH_SECRET: sentinel }, path), /Unexpected or missing build/);
  assert.throws(() => childEnvironment("setup", { ...setupConfig, SUPABASE_DB_URL: undefined }, path), /Unexpected or missing setup/);
});

test("production dotenv files stop local preview setup", async (t) => {
  const dir = await mkdtemp("/tmp/beachhero-preview-test-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(`${dir}/.env.example`, `SUPABASE_DB_URL=${sentinel}\n`);
  await assertNoNextEnvFiles(dir);
  await writeFile(`${dir}/.env.production.local`, `SUPABASE_DB_URL=${sentinel}\n`);
  await assert.rejects(assertNoNextEnvFiles(dir), /without \.env\.production\.local/);
});

test("preview config uses distinct ports, disables seeding and retains the checked-in auth limits", async () => {
  const ports = previewPorts("38467", "64920");
  assert.throws(() => previewPorts("64921", "64920"), /distinct non-default/);
  assert.throws(() => previewPorts("38467", "54320"), /distinct non-default/);
  const original = await readFile(new URL("../../../supabase/config.toml", import.meta.url), "utf8");
  const config = previewSupabaseConfig(original, "testproject", ports);
  assert.match(config, /^project_id = "testproject"$/m);
  assert.match(config, /^port = 64922$/m);
  assert.match(config, /^smtp_port = 64925$/m);
  assert.match(config, /^additional_redirect_urls = \["http:\/\/127\.0\.0\.1:38467\/auth\/link-existing\/callback"\]$/m);
  assert.match(config, /\[db\.seed\][^[]+enabled = false/);
  const limits = /\[auth\.rate_limit\][^[]+/;
  assert.equal(config.match(limits)?.[0], original.match(limits)?.[0]);
  const hosted = previewSupabaseConfig(original, "hostedfixture", ports, true);
  assert.match(hosted, /\[auth\.hook\.password_verification_attempt\]\nenabled = false/);
  assert.match(hosted, /\[auth\.hook\.custom_access_token\]\nenabled = true/);
});

test("loopback binding checks fail closed with synthetic network and port metadata", () => {
  assertLoopbackNetwork("bridge|false|127.0.0.1|nat|");
  assert.throws(() => assertLoopbackNetwork("bridge|true|127.0.0.1"), /IPv6 disabled/);
  assert.throws(() => assertLoopbackNetwork("bridge|false|0.0.0.0"), /IPv6 disabled/);

  const ports = previewPorts();
  const network = "testproject-loopback";
  const project = "testproject";
  const container = (name: string, bindings: object) =>
    [JSON.stringify(`/supabase_${name}_${project}`), JSON.stringify(network), "1", JSON.stringify(bindings)].join("|");
  const onPort = (port: number) => [{ HostIp: "127.0.0.1", HostPort: String(port) }];
  const metadata = [
    container("db", { "5432/tcp": onPort(ports.db) }),
    container("kong", { "8000/tcp": onPort(ports.api) }),
    container("inbucket", { "8025/tcp": onPort(ports.inbox), "1025/tcp": onPort(ports.smtp) }),
  ].join("\n");
  assertLoopbackBindings(metadata, network, project, ports);
  assert.throws(() => assertLoopbackBindings(metadata.replace("127.0.0.1", "0.0.0.0"), network, project, ports), /non-loopback/);
  assert.throws(() => assertLoopbackBindings(metadata.replace("127.0.0.1", "::"), network, project, ports), /non-loopback/);
  assert.throws(() => assertLoopbackBindings(metadata.replace(network, "bridge"), network, project, ports), /outside its dedicated/);
  assert.throws(() => assertLoopbackBindings(metadata.replace("|1|", "|2|"), network, project, ports), /outside its dedicated/);
  assert.throws(() => assertLoopbackBindings(metadata.split("\n")[0], network, project, ports), /not published/);
  assert.throws(() => assertLoopbackBindings(metadata + "\n" + container("other", { "9000/tcp": onPort(65000) }), network, project, ports), /unexpected/);
});

test("each verification process receives only the secrets its role needs", () => {
  const values = (...names: string[]) => Object.fromEntries(names.map((name) => [name, sentinel]));
  const publicNames = Object.keys(publicConfig);
  const browserNames = [...publicNames, "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "APP_URL", "MAILPIT_URL",
    "BEACHHERO_AUTH_DB_URL", "BEACHHERO_READER_CLIENT_ID", "BEACHHERO_READER_CLIENT_SECRET", "BEACHHERO_FIXTURE_JWT_SECRET"];
  const roles = {
    sql: ["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD"],
    reader: [...publicNames, "SUPABASE_SERVICE_ROLE_KEY"],
    hostedCheck: [...publicNames, "SUPABASE_DB_URL", "BEACHHERO_FIXTURE_JWT_SECRET"],
    lifecycle: [...publicNames, "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "APP_URL", "APP_ORIGIN",
      "BEACHHERO_OIDC_ISSUER", "BEACHHERO_AUTH_DB_URL", "BETTER_AUTH_SECRET", "BEACHHERO_TEST_SMTP_PORT",
      "SUPABASE_MEDIA_READER_EMAIL", "SUPABASE_MEDIA_READER_PASSWORD", "REQUIRE_FFPROBE", "BEACHHERO_FIXTURE_JWT_SECRET"],
    browser: browserNames,
    mobileBrowser: [...browserNames, "APP_ORIGIN", "BEACHHERO_OIDC_ISSUER", "BETTER_AUTH_SECRET", "BEACHHERO_TEST_SMTP_PORT"],
  } as const;
  for (const [role, names] of Object.entries(roles) as [keyof typeof roles, readonly string[]][]) {
    const config = values(...names);
    assert.deepEqual(childEnvironment(role, config, "/usr/bin"), { ...config, PATH: "/usr/bin" });
    assert.throws(() => childEnvironment(role, { ...config, BEACHHERO_LOCAL_JWT_SECRET: sentinel }, "/usr/bin"),
      new RegExp(`Unexpected or missing ${role}`));
    for (const key of MAIL_ENV_KEYS) {
      assert.throws(() => childEnvironment(role, { ...config, [key]: sentinel }, "/usr/bin"),
        new RegExp(`Unexpected or missing ${role}`));
    }
  }
  assert.throws(() => childEnvironment("browser", { ...values(...browserNames), BETTER_AUTH_SECRET: sentinel }, "/usr/bin"),
    /Unexpected or missing browser/);
  // The signing key stays with the bridge, and operator keys never reach the app.
  assert.throws(() => childEnvironment("app", { ...appConfig, SUPABASE_SERVICE_ROLE_KEY: sentinel }, "/usr/bin"));
});

test("only the app process may receive an injected Maps browser key", () => {
  const key = "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY";
  const app = childEnvironment("app", { ...appConfig, [key]: sentinel }, "/usr/bin");
  assert.equal(app[key], sentinel);
  assert.equal(childEnvironment("app", appConfig, "/usr/bin")[key], undefined);
  assert.throws(() => childEnvironment("app", { ...appConfig, [key]: "" }, "/usr/bin"), /Unexpected or missing app/);
  assert.throws(() => childEnvironment("build", { ...publicConfig, [key]: sentinel }, "/usr/bin"), /Unexpected or missing build/);
});

test("only the app process may receive real-mail settings, and only from the operator's shell", () => {
  const path = "/usr/bin:/bin";
  const mail = {
    BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: sentinel, BEACHHERO_SMTP_PORT: sentinel, BEACHHERO_SMTP_USER: sentinel,
    BEACHHERO_SMTP_PASS: sentinel, BEACHHERO_MAIL_FROM: sentinel, BEACHHERO_MAIL_ALLOWED_RECIPIENTS: sentinel,
    BEACHHERO_SMTP_CA_FILE: sentinel,
  };
  const app = childEnvironment("app", { ...appConfig, ...mail }, path);
  for (const [name, value] of Object.entries(mail)) assert.equal(app[name], value);
  const bridgeConfig = { ...sharedConfig, ...readerConfig, BEACHHERO_LOCAL_JWT_SECRET: sentinel };
  const roles: [Parameters<typeof childEnvironment>[0], Record<string, string>][] = [
    ["build", publicConfig], ["bridge", bridgeConfig],
    ["setup", { ...publicConfig, ...sharedConfig, APP_ORIGIN: sentinel, BEACHHERO_TEST_SMTP_PORT: sentinel, SUPABASE_DB_URL: sentinel }],
  ];
  for (const [role, config] of roles) {
    const own = childEnvironment(role, config, path);
    for (const name of Object.keys(mail)) assert.equal(own[name], undefined, `${role} has no ${name}`);
    for (const name of Object.keys(mail)) {
      assert.throws(() => childEnvironment(role, { ...config, [name]: sentinel }, path), /Unexpected or missing/, `${role} refuses ${name}`);
    }
  }
  assert.throws(() => childEnvironment("app", { ...appConfig, BEACHHERO_SMTP_PASS: "" }, path), /Unexpected or missing app/);
});

test("--checks ignores real-mail settings from the shell and prints none of them", () => {
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", new URL("./launch-better-auth-preview.mts", import.meta.url).pathname, "--checks", "38999", "65390",
  ], { encoding: "utf8", env: { PATH: "/nonexistent", BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_PASS: sentinel }, timeout: 20_000 });
  assert.match(result.stdout, /Ignoring real-mail settings/);
  assert.ok(!(result.stdout + result.stderr).includes(sentinel));
});

test("a bad real-mail setting stops the launcher before any stack exists, without echoing values", () => {
  const secretWord = "private-allow-list-sentinel";
  for (const env of [
    { BEACHHERO_MAIL_MODE: "smtp" },
    { BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: "smtp.mail.example", BEACHHERO_SMTP_PORT: "465", BEACHHERO_SMTP_USER: secretWord,
      BEACHHERO_SMTP_PASS: sentinel, BEACHHERO_MAIL_FROM: "signin@mail.example", BEACHHERO_MAIL_ALLOWED_RECIPIENTS: "*" },
    { BEACHHERO_MAIL_MODE: "real" },
  ]) {
    const result = spawnSync(process.execPath, [
      "--experimental-strip-types", new URL("./launch-better-auth-preview.mts", import.meta.url).pathname,
    ], { encoding: "utf8", env: { PATH: "/nonexistent", ...env }, timeout: 20_000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /BEACHHERO_(?:MAIL|SMTP)/);
    assert.ok(!(result.stdout + result.stderr).includes(sentinel) && !(result.stdout + result.stderr).includes(secretWord));
    assert.doesNotMatch(result.stdout, /Disposable project/);
  }
});

test("SMTP credentials and recipient values are absent from launcher output even in a CI shell", () => {
  const login = "synthetic-smtp-login";
  const from = "sender@rehearsal.invalid";
  const recipient = "recipient@rehearsal.invalid";
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", new URL("./launch-better-auth-preview.mts", import.meta.url).pathname,
  ], { encoding: "utf8", env: {
    PATH: "/nonexistent", GITHUB_ACTIONS: "true", BEACHHERO_MAIL_MODE: "smtp",
    BEACHHERO_SMTP_HOST: "smtp.rehearsal.invalid", BEACHHERO_SMTP_PORT: "587", BEACHHERO_SMTP_USER: login,
    BEACHHERO_SMTP_PASS: sentinel, BEACHHERO_MAIL_FROM: from, BEACHHERO_MAIL_ALLOWED_RECIPIENTS: recipient,
  }, timeout: 20_000 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Real mail: smtp mode, 1 approved recipient/);
  for (const value of [login, sentinel, from, recipient]) {
    assert.ok(!(result.stdout + result.stderr).includes(value), "The launcher emitted a private mail setting");
  }
});
