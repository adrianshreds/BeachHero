import { randomBytes } from "node:crypto";
import { access, writeFile } from "node:fs/promises";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { testUtils } from "better-auth/plugins";
import { Pool } from "pg";
import { fixtureDatabaseUrl, loopbackOrigin } from "./lib/integration-url-policy.mts";
import { buildConfig, dataAudience, identityOrigin, oidcIssuer, READER_SCOPE, requiredEnv } from "../src/lib/better-auth/config.ts";

const output = process.argv[2];
if (!output) throw new Error("Pass a private output file for the preview environment");
const outputExists = await access(output).then(() => true, () => false);
if (outputExists) throw new Error("Reuse the preview environment file or choose a fresh path");
if (identityOrigin() !== oidcIssuer()) throw new Error("This loopback preview serves both domains on one origin");
const apiOrigin = loopbackOrigin(requiredEnv("NEXT_PUBLIC_SUPABASE_URL"), "NEXT_PUBLIC_SUPABASE_URL");
const databaseUrl = fixtureDatabaseUrl(requiredEnv("SUPABASE_DB_URL"));
const bridgeOrigin = loopbackOrigin(requiredEnv("BEACHHERO_TOKEN_BRIDGE_ORIGIN"), "BEACHHERO_TOKEN_BRIDGE_ORIGIN");
if ([new URL(apiOrigin), new URL(bridgeOrigin), databaseUrl].some((url) => url.hostname !== "127.0.0.1" || !url.port)
    || new URL(apiOrigin).port === "54321" || databaseUrl.port === "54322") {
  throw new Error("Use a separate disposable loopback Supabase stack");
}

const operator = new Pool({ connectionString: databaseUrl.href });
const rolePassword = randomBytes(32).toString("hex");
const { rows } = await operator.query(
  "select exists (select 1 from pg_namespace where nspname = 'better_auth') as initialized",
);
if (rows[0].initialized) {
  await operator.end();
  throw new Error("Use a fresh stack or reuse its specific private environment file");
}

const connection = await operator.connect();
try {
  await connection.query("begin");
  await connection.query(`create role bh_better_auth_app login nobypassrls password '${rolePassword}'`);
  await connection.query("grant beachhero_identity_bridge, beachhero_clip_verifier, beachhero_profile_avatar_writer to bh_better_auth_app");
  await connection.query("create schema better_auth");
  await connection.query("grant usage, create on schema better_auth to bh_better_auth_app");
  await connection.query("commit");
} catch (error) {
  await connection.query("rollback");
  throw error;
} finally {
  connection.release();
  await operator.end();
}

databaseUrl.username = "bh_better_auth_app";
databaseUrl.password = rolePassword;
process.env.BEACHHERO_AUTH_DB_URL = databaseUrl.href;
process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("base64url");

const { auth, pool } = buildConfig(true);
try {
  const migrations = await getMigrations(auth.options);
  await migrations.runMigrations();
  await pool.query(`create table settings_proof (
    id text primary key, expires_at timestamptz not null
  )`);

  await pool.query(`create table auth_budget (
    bucket text primary key, count integer not null, expires_at timestamptz not null
  )`);
  await pool.query(`create table legacy_link_challenge (
    id text primary key, user_id text not null references "user"(id) on delete cascade,
    verifier text not null, expires_at timestamptz not null
  )`);
  // The canonical deletion functions run as the migration owner. Give them
  // only the records they need to locate, revoke and remove an identity.
  await pool.query(`grant select (id, email, "emailVerified"), delete on table "user" to postgres;
    grant select ("userId"), delete on table session to postgres;
    grant select (identifier, value), delete on table verification to postgres;`);
  const fixtureAuth = betterAuth({ ...auth.options, plugins: [...auth.options.plugins, testUtils()] });
  const { test } = await fixtureAuth.$context;
  const user = await test.saveUser(test.createUser({ email: "reader-operator@example.test", emailVerified: true }));
  const { headers } = await test.login({ userId: user.id });
  const reader = await fixtureAuth.api.adminCreateOAuthClient({
    headers,
    body: {
      client_name: "BeachHero preview published media reader",
      grant_types: ["client_credentials"],
      client_credentials_scopes: [READER_SCOPE],
      token_endpoint_auth_method: "client_secret_post",
      resources: [dataAudience()],
      metadata: { publishedReader: true },
    },
  });
  if (!reader.client_secret) throw new Error("Expected a confidential reader client");
  await fixtureAuth.api.signOut({ headers });

  const env = {
    APP_ORIGIN: identityOrigin(),
    BEACHHERO_OIDC_ISSUER: oidcIssuer(),
    NEXT_PUBLIC_SUPABASE_URL: apiOrigin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: requiredEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    BEACHHERO_AUTH_DB_URL: databaseUrl.href,
    BETTER_AUTH_SECRET: requiredEnv("BETTER_AUTH_SECRET"),
    BEACHHERO_TEST_SMTP_PORT: requiredEnv("BEACHHERO_TEST_SMTP_PORT"),
    BEACHHERO_TOKEN_BRIDGE_ORIGIN: bridgeOrigin,
    BEACHHERO_TOKEN_BRIDGE_KEY: randomBytes(32).toString("base64url"),
    BEACHHERO_READER_CLIENT_ID: reader.client_id,
    BEACHHERO_READER_CLIENT_SECRET: reader.client_secret,
  };
  await writeFile(output, Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}\n`).join(""),
    { mode: 0o600, flag: "wx" });
  console.log("Initialized Better Auth and the confidential reader in the disposable preview");
} finally {
  await pool.end();
}
