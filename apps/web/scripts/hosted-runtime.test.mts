import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMailConfig, mayReceive } from "../src/lib/better-auth/mail.ts";
import { databaseOptions, environmentOrigin, hostedRuntime, identityDatabaseOptions, ingressClient,
  validateHostedConfig } from "../src/lib/runtime-policy.ts";

const httpsApp = "https://beachhero.app";
const env = {
  BEACHHERO_DEPLOYMENT: "hosted", APP_ORIGIN: httpsApp,
  BEACHHERO_AUTH_DB_URL: "postgresql://bh_better_auth_app:synthetic@127.0.0.1:5432/beachhero",
  BEACHHERO_DB_URL: "postgresql://bh_app:synthetic@127.0.0.1:5432/beachhero",
  BEACHHERO_MEDIA_ROOT: "/var/lib/beachhero/media",
  BEACHHERO_INGRESS_KEY: "ab".repeat(32), BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: "smtp.example.invalid",
  BEACHHERO_SMTP_PORT: "587", BEACHHERO_SMTP_USER: "synthetic", BEACHHERO_SMTP_PASS: "synthetic",
  BEACHHERO_MAIL_FROM: "sender@example.invalid",
};

test("production app, database and media root require explicit hosted configuration", () => {
  assert.equal(hostedRuntime({}), false);
  assert.throws(() => hostedRuntime({ BEACHHERO_DEPLOYMENT: "production" }));
  assert.throws(() => environmentOrigin(httpsApp, "APP_ORIGIN", {}));
  assert.equal(environmentOrigin(httpsApp, "APP_ORIGIN", env), httpsApp);
  assert.doesNotThrow(() => validateHostedConfig(env));
  for (const invalid of [
    { APP_ORIGIN: "http://beachhero.app" }, { APP_ORIGIN: httpsApp + "/settings" },
    { BEACHHERO_MAIL_MODE: "fixture" }, { BEACHHERO_TEST_SMTP_PORT: "12345" },
    { BEACHHERO_INGRESS_KEY: "" }, { BEACHHERO_MEDIA_ROOT: "media" }, { BEACHHERO_MEDIA_ROOT: "" },
    { BEACHHERO_DB_URL: "" },
    // Each pool must use its own login: the data pool never gets the identity login or the reverse.
    { BEACHHERO_DB_URL: env.BEACHHERO_AUTH_DB_URL }, { BEACHHERO_AUTH_DB_URL: env.BEACHHERO_DB_URL },
  ]) assert.throws(() => validateHostedConfig({ ...env, ...invalid }));
});

test("database URLs name the right login and database and verify any remote host", () => {
  assert.deepEqual(databaseOptions(env.BEACHHERO_DB_URL, "bh_app"), { connectionString: env.BEACHHERO_DB_URL });
  const remote = env.BEACHHERO_DB_URL.replace("127.0.0.1", "db.example.invalid");
  assert.deepEqual(databaseOptions(remote, "bh_app").ssl, { rejectUnauthorized: true });
  assert.deepEqual(identityDatabaseOptions(env.BEACHHERO_AUTH_DB_URL.replace("127.0.0.1", "db.example.invalid")).ssl,
    { rejectUnauthorized: true });
  for (const url of [
    env.BEACHHERO_DB_URL.replace("bh_app", "postgres"),
    env.BEACHHERO_DB_URL.replace("/beachhero", "/postgres"),
    env.BEACHHERO_DB_URL.replace("bh_app:synthetic", "bh_app"),
    env.BEACHHERO_DB_URL + "?sslmode=disable",
    env.BEACHHERO_DB_URL + "?host=10.0.0.1",
    env.BEACHHERO_DB_URL + "?options=-c%20role%3Dservice_role",
  ]) assert.throws(() => databaseOptions(url, "bh_app"));
});

test("hosted throttling accepts exactly one authenticated client IP and rejects spoofed forwarding headers", () => {
  const input = new Headers({ "x-forwarded-for": "192.0.2.22" });
  assert.equal(ingressClient(input, {}), "loopback");
  assert.equal(ingressClient(input, env), null);
  input.set("x-beachhero-client-ip", "198.51.100.2");
  input.set("x-beachhero-ingress-key", "cd".repeat(32));
  assert.equal(ingressClient(input, env), null);
  input.set("x-beachhero-ingress-key", env.BEACHHERO_INGRESS_KEY);
  assert.equal(ingressClient(input, env), "198.51.100.2");
  for (const [incoming, normalized] of [
    ["::FFFF:198.51.100.2", "198.51.100.2"], ["2001:0db8:0:0:0:0:0:0001", "2001:db8::1"],
    ["2001:db8::2", "2001:db8::2"], ["192.0.2.1, 198.51.100.2", null], ["192.0.2.1:443", null],
    ["unknown", null], ["fe80::1%ens3", null],
  ]) {
    input.set("x-beachhero-client-ip", incoming!);
    assert.equal(ingressClient(input, env), normalized);
  }
});

test("public hosted signup is opt-in by deployment and still validates addresses", () => {
  const config = parseMailConfig(env);
  assert.ok(mayReceive(config, "reader@public.invalid"));
  assert.ok(mayReceive(config, "photographer@another.invalid"));
  assert.ok(!mayReceive(config, "reader@example.test"));
  assert.ok(!mayReceive(config, "reader@public.invalid <other@public.invalid>"));
  const allowlisted = parseMailConfig({ ...env, BEACHHERO_MAIL_ALLOWED_RECIPIENTS: "reader@public.invalid" });
  assert.ok(mayReceive(allowlisted, "reader@public.invalid"));
  assert.ok(!mayReceive(allowlisted, "photographer@another.invalid"));
  assert.throws(() => parseMailConfig({ ...env, BEACHHERO_DEPLOYMENT: "local" }));
});
