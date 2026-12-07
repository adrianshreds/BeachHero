// A database provisioned the way production is (migrations, then provision-roles.sql, then
// `npm run auth-schema`) accepts a sign-in email request. Before this step the better_auth schema is
// empty, which is how a new server looks: nobody can sign in until the operator script has run.
// Disposable stack, synthetic addresses, a local inbox; nothing is sent anywhere.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startPlainInbox, type Inbox } from "./lib/plain-inbox.mts";
import { startStack, type Stack } from "./lib/stack.mts";

const web = fileURLToPath(new URL("../", import.meta.url));
let stack: Stack;
let inbox: Inbox;

before(async () => {
  inbox = await startPlainInbox();
  process.env.BEACHHERO_TEST_SMTP_PORT = String(inbox.port);
  // No Better Auth tables: exactly what provision-roles.sql leaves behind.
  stack = await startStack({ authSchema: false });
});
after(async () => {
  await stack?.stop();
  await inbox?.close();
});

/** The operator script, in the environment migrate.sh gives it: hosted mode and nothing about mail, media or ingress. */
function authSchema(databaseUrl: string) {
  return spawnSync(process.execPath, ["--experimental-strip-types", "scripts/auth-schema.mts"], {
    cwd: web, encoding: "utf8",
    env: {
      PATH: process.env.PATH, BEACHHERO_DEPLOYMENT: "hosted", APP_ORIGIN: "https://beachhero.example",
      BEACHHERO_AUTH_DB_URL: databaseUrl, BETTER_AUTH_SECRET: "synthetic-secret-for-the-schema-script-only-0123456789",
    },
  });
}

const tables = async () => (await stack.operator.query<{ table_name: string }>(
  "select table_name from information_schema.tables where table_schema = 'better_auth' order by 1")).rows.map((row) => row.table_name);

test("a database provisioned the production way refuses sign-in until `npm run auth-schema` has run, then accepts it", async () => {
  assert.deepEqual(await tables(), [], "provisioning creates the schema but no tables");
  const { buildConfig } = await import("../src/lib/better-auth/config.ts");
  const email = `new-server-${randomUUID().slice(0, 8)}@example.test`;
  const request = (config: ReturnType<typeof buildConfig>) =>
    config.auth.api.signInMagicLink({ headers: new Headers(), body: { email, metadata: { browser: "synthetic", locale: "en", cookieKey: randomUUID() } } });
  // Better Auth remembers a failed start (a missing schema), so a server needs a restart after the
  // script has run, as a new deploy does: the next lines use a second configuration for that.
  const empty = buildConfig();
  try {
    await assert.rejects(request(empty), /schema mismatch|Missing tables/i, "without the tables a sign-in request fails");
    assert.equal(inbox.to(email).length, 0);
  } finally {
    await empty.pool.end();
  }
  const config = buildConfig();
  try {

    const first = authSchema(stack.authUrl);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Sign-in tables are in place/);
    const created = await tables();
    for (const name of ["user", "session", "account", "verification", "settings_proof", "auth_budget", "legacy_link_challenge", "sign_in_code"]) {
      assert.ok(created.includes(name), `${name} exists`);
    }

    // Safe to repeat: same tables, still exit 0.
    const again = authSchema(stack.authUrl);
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(await tables(), created);

    // The private deletion functions can read what they need (the grants in the script took effect).
    const mailbox = await stack.operator.query("select beachhero_private.mailbox_deletion_pending($1) as pending", [email]);
    assert.equal(mailbox.rows[0].pending, false);

    await request(config);
    const message = await inbox.waitFor(email);
    const link = message.text.match(/https?:\/\/\S+\/auth\/callback\?\S+/)?.[0];
    assert.ok(link, "the email carries the sign-in link");
    const { rows } = await stack.operator.query("select count(*)::int as n from better_auth.verification");
    assert.equal(rows[0].n, 1, "one pending sign-in is stored (hashed)");

    // Redeeming the link stores a session without the visitor's IP address, and with the browser text.
    const token = new URL(link).searchParams.get("token")!;
    const verified = await config.auth.api.magicLinkVerify({
      query: { token }, asResponse: true,
      headers: new Headers({ "x-forwarded-for": "203.0.113.7", "x-real-ip": "203.0.113.7", "user-agent": "Synthetic Browser/1.0" }),
    });
    assert.equal(verified.ok, true);
    const session = await stack.operator.query(`select "ipAddress", "userAgent" from better_auth.session`);
    assert.equal(session.rowCount, 1);
    assert.ok(!session.rows[0].ipAddress, "the session does not keep the IP address");
    assert.equal(session.rows[0].userAgent, "Synthetic Browser/1.0", "the user agent is kept, and /privacy says so");
    assert.ok(!JSON.stringify(await stack.operator.query("select * from better_auth.session")).includes("203.0.113.7"));
  } finally {
    await config.pool.end();
  }
});

test("the schema script fails clearly, and without echoing a password, when it cannot connect", () => {
  const wrong = new URL(stack.authUrl);
  wrong.password = "wrong-password-sentinel";
  const run = authSchema(wrong.href);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Preparing the sign-in tables failed/);
  assert.equal((run.stdout + run.stderr).includes("wrong-password-sentinel"), false);
});

test("the schema script needs no mail, media or ingress settings", () => {
  // The helper above passes only the database URL, origin and secret; a missing database URL is refused.
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/auth-schema.mts"], {
    cwd: web, encoding: "utf8", env: { PATH: process.env.PATH, BEACHHERO_DEPLOYMENT: "hosted", APP_ORIGIN: "https://beachhero.example", BETTER_AUTH_SECRET: "x".repeat(40) },
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /BEACHHERO_AUTH_DB_URL is required/);
});
