import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMailConfig, mayReceive } from "../src/lib/better-auth/mail.ts";
import { environmentOrigin, gatewayFetch, hostedRuntime, identityDatabaseOptions, ingressClient,
  validateHostedConfig } from "../src/lib/runtime-policy.ts";

const httpsApp = "https://beachhero.app";
const env = {
  BEACHHERO_DEPLOYMENT: "hosted", APP_ORIGIN: httpsApp, BEACHHERO_OIDC_ISSUER: httpsApp,
  NEXT_PUBLIC_SUPABASE_URL: "https://synthetic.example.invalid",
  BEACHHERO_AUTH_DB_URL: "postgresql://bh_better_auth_app.fixture:synthetic@db.example.invalid/postgres",
  BEACHHERO_INGRESS_KEY: "ab".repeat(32), BEACHHERO_MAIL_MODE: "smtp", BEACHHERO_SMTP_HOST: "smtp.example.invalid",
  BEACHHERO_SMTP_PORT: "587", BEACHHERO_SMTP_USER: "synthetic", BEACHHERO_SMTP_PASS: "synthetic",
  BEACHHERO_MAIL_FROM: "sender@example.invalid",
};

test("production app, issuer, gateway and database require explicit hosted configuration", () => {
  assert.equal(hostedRuntime({}), false);
  assert.throws(() => hostedRuntime({ BEACHHERO_DEPLOYMENT: "production" }));
  assert.throws(() => environmentOrigin(httpsApp, "APP_ORIGIN", {}));
  assert.equal(environmentOrigin(httpsApp, "APP_ORIGIN", env), httpsApp);
  assert.doesNotThrow(() => validateHostedConfig(env));
  for (const invalid of [
    { APP_ORIGIN: "http://beachhero.app" }, { BEACHHERO_OIDC_ISSUER: "https://staging.beachhero.app" },
    { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" }, { APP_ORIGIN: httpsApp + "/settings" },
    { BEACHHERO_MAIL_MODE: "fixture" }, { BEACHHERO_TEST_SMTP_PORT: "12345" },
    { BEACHHERO_TOKEN_BRIDGE_ORIGIN: "http://127.0.0.1:39331" }, { BEACHHERO_INGRESS_KEY: "" },
  ]) assert.throws(() => validateHostedConfig({ ...env, ...invalid }));

  assert.deepEqual(identityDatabaseOptions(env.BEACHHERO_AUTH_DB_URL, env).ssl, { rejectUnauthorized: true });
  for (const url of [
    env.BEACHHERO_AUTH_DB_URL.replace("bh_better_auth_app.fixture", "postgres"),
    env.BEACHHERO_AUTH_DB_URL + "?sslmode=disable",
    env.BEACHHERO_AUTH_DB_URL + "?host=127.0.0.1",
  ]) assert.throws(() => identityDatabaseOptions(url, env));
});

test("only the configured TLS gateway receives credentials and cannot redirect them", async () => {
  const destination = env.NEXT_PUBLIC_SUPABASE_URL;
  const seen: string[] = [];
  const get = gatewayFetch(destination, async (input, init) => {
    seen.push(String(input));
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    return new Response("true");
  });
  const response = await get("/rest/v1/rpc/hosted_credential_ready", { redirect: "follow" });
  assert.equal(await response.json(), true);
  assert.deepEqual(seen, [destination + "/rest/v1/rpc/hosted_credential_ready"]);
  for (const url of [
    "https://elsewhere.invalid", "//elsewhere.invalid", "http://synthetic.example.invalid",
    "https://synthetic.example.invalid:8443", "https://someuser@synthetic.example.invalid",
  ]) assert.throws(() => get(url));
  assert.equal(seen.length, 1);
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
