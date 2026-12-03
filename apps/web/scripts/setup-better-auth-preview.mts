import { randomBytes } from "node:crypto";
import { access, writeFile } from "node:fs/promises";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { testUtils } from "better-auth/plugins";
import { Pool } from "pg";
import { buildConfig, dataAudience, identityOrigin, READER_SCOPE, requiredEnv } from "../src/lib/better-auth/config.ts";

const output = process.argv[2];
if (!output) throw new Error("Pass a private output file for the preview environment");
const outputExists = await access(output).then(() => true, () => false);
if (outputExists) throw new Error("Reuse the preview environment file or choose a fresh path");
identityOrigin();
const apiUrl = new URL(requiredEnv("NEXT_PUBLIC_SUPABASE_URL"));
const databaseUrl = new URL(requiredEnv("SUPABASE_DB_URL"));
if (apiUrl.hostname !== "127.0.0.1" || apiUrl.protocol !== "http:" || !apiUrl.port ||
    databaseUrl.hostname !== "127.0.0.1" || databaseUrl.protocol !== "postgresql:" || !databaseUrl.port ||
    apiUrl.port === "54321" || databaseUrl.port === "54322") {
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
  await connection.query("grant beachhero_identity_bridge to bh_better_auth_app");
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
    NEXT_PUBLIC_SUPABASE_URL: apiUrl.origin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: requiredEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    BEACHHERO_AUTH_DB_URL: databaseUrl.href,
    BETTER_AUTH_SECRET: requiredEnv("BETTER_AUTH_SECRET"),
    BEACHHERO_TEST_SMTP_PORT: requiredEnv("BEACHHERO_TEST_SMTP_PORT"),
    BEACHHERO_LOCAL_JWT_SECRET: requiredEnv("BEACHHERO_LOCAL_JWT_SECRET"),
    BEACHHERO_READER_CLIENT_ID: reader.client_id,
    BEACHHERO_READER_CLIENT_SECRET: reader.client_secret,
  };
  await writeFile(output, Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}\n`).join(""),
    { mode: 0o600, flag: "wx" });
  console.log("Initialized Better Auth and the confidential reader in the disposable preview");
} finally {
  await pool.end();
}
