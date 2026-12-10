// A disposable, loopback-only BeachHero data stack for tests: plain PostgreSQL in Docker with the
// reviewed migrations and the two application logins, a private media root, and Better Auth's tables.
// Synthetic data only. Everything is removed by stop() and when the process exits.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import pg from "pg";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { compat } from "./compat.mts";
import { createFixtureSql } from "./lifecycle-fixture-sql.mts";
import { startPostgres } from "./pg-fixture.mts";
import { installAuthSchema } from "./install-auth-schema.mts";

const provisioning = fileURLToPath(new URL("../../../../db/provision-roles.sql", import.meta.url));

export type Stack = Awaited<ReturnType<typeof startStack>>;

/** `migrations`: a directory (trailing slash) to apply only its migrations, as an older release would have. */
export async function startStack({ authSchema = true, migrations }: { authSchema?: boolean; migrations?: string } = {}) {
  const postgres = await startPostgres(migrations ? { migrations } : {});
  const appPassword = randomBytes(18).toString("base64url");
  const authPassword = randomBytes(18).toString("base64url");
  const sweepPassword = randomBytes(18).toString("base64url");
  const admin = new URL(postgres.adminUrl);
  const run = spawnSync("psql", ["--no-psqlrc", "--no-password", "--quiet", "--set=ON_ERROR_STOP=1", "--file", provisioning], {
    encoding: "utf8",
    // Passwords travel in the environment, as in production: never on the command line.
    env: { PATH: process.env.PATH, BEACHHERO_APP_PASSWORD: appPassword, BEACHHERO_AUTH_PASSWORD: authPassword, BEACHHERO_SWEEP_PASSWORD: sweepPassword, PGHOST: admin.hostname, PGPORT: admin.port, PGDATABASE: admin.pathname.slice(1),
      PGUSER: "postgres", PGPASSWORD: decodeURIComponent(admin.password) },
  });
  if (run.status !== 0) {
    postgres.stop();
    throw new Error(`role provisioning failed: ${run.stderr.trim()}`);
  }
  const mediaRoot = mkdtempSync(join(tmpdir(), "bh-media-"));
  const dataUrl = postgres.urlFor("bh_app", appPassword);
  const authUrl = postgres.urlFor("bh_better_auth_app", authPassword);
  const sweepUrl = postgres.urlFor("bh_sweep", sweepPassword);
  Object.assign(process.env, {
    BEACHHERO_DEPLOYMENT: "local",
    BEACHHERO_DB_URL: dataUrl,
    BEACHHERO_AUTH_DB_URL: authUrl,
    BEACHHERO_MEDIA_ROOT: mediaRoot,
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
    BEACHHERO_TEST_SMTP_PORT: process.env.BEACHHERO_TEST_SMTP_PORT ?? "39025",
  });
  process.env.APP_ORIGIN ??= "http://127.0.0.1:38400";

  const sql = createFixtureSql(postgres.adminUrl);
  const operator = new pg.Pool({ connectionString: postgres.adminUrl, max: 8 });
  const { createDb, createOwnerDb } = await import("../../src/lib/db/client.ts");
  const { appPool, closeAppPool } = await import("../../src/lib/db/pool.ts");
  const { createObjectStore } = await import("../../src/lib/storage/object-store.ts");
  const store = createObjectStore(mediaRoot);
  let authRuntime: Awaited<ReturnType<typeof import("../../src/lib/better-auth/config.ts")["buildConfig"]>> | undefined;
  if (authSchema) {
    const { buildConfig } = await import("../../src/lib/better-auth/config.ts");
    authRuntime = buildConfig();
    await installAuthSchema(authRuntime);
  }

  const stack = {
    postgres, mediaRoot, store, sql, operator, dataUrl, authUrl, sweepUrl,
    /** Better Auth's pool: the login that also runs the publication worker. */
    operatorAuthPool: authRuntime?.pool as pg.Pool,
    /** The data login acting as one role for one transaction at a time, exactly as the server does. */
    db: {
      anon: () => createDb(appPool(), { role: "anon" }),
      reader: () => createDb(appPool(), { role: "reader" }),
      /** the database owner, as operator tooling would run. */
      admin: () => createOwnerDb(operator),
      account: (id: string, scope?: Parameters<typeof createDb>[1] extends infer A ? A extends { scope?: infer S } ? S : never : never) =>
        createDb(appPool(), { role: "authenticated", account: id, scope }),
    },
    /**
     * A synthetic account with a real Better Auth session (cookie header), made the way a first
     * sign-in makes one: a verified identity subject resolved to a canonical account.
     */
    async signIn(label: string, { moderator = false } = {}) {
      assert.ok(authRuntime, "startStack({ authSchema: true }) is required for sessions");
      const email = `${label}-${randomUUID().slice(0, 8)}@example.test`;
      const fixture = betterAuth({ ...authRuntime.auth.options, plugins: [...authRuntime.auth.options.plugins, testUtils()] });
      const { test } = await fixture.$context;
      const user = await test.saveUser(test.createUser({ email, emailVerified: true }));
      const { id } = await stack.createAccount(label, { moderator, subject: user.id });
      const { headers } = await test.login({ userId: user.id });
      const cookie = headers.get("cookie");
      assert.ok(cookie, "Better Auth did not generate the fixture session cookie");
      return { id, email, subject: user.id, cookie };
    },
    /** supabase-js-shaped facades (see compat.mts) for porting older suites. */
    client: {
      anon: () => compat(stack.db.anon(), store),
      reader: () => compat(stack.db.reader(), store),
      admin: () => compat(stack.db.admin(), store),
      account: (id: string) => compat(stack.db.account(id), store),
    },
    /** A synthetic account, created the way a first sign-in creates one. */
    async createAccount(label: string, { moderator = false, subject = randomUUID() } = {}) {
      const { rows: [{ id }] } = await operator.query<{ id: string }>(
        "select beachhero_private.resolve_better_auth_account('urn:beachhero:identity:better-auth:primary', $1) as id", [subject]);
      if (moderator) await operator.query("update public.profiles set is_moderator = true where id = $1", [id]);
      return { id, subject, label };
    },
    async stop() {
      await authRuntime?.pool.end().catch(() => {});
      await closeAppPool().catch(() => {});
      await operator.end().catch(() => {});
      rmSync(mediaRoot, { recursive: true, force: true });
      postgres.stop();
    },
  };
  return stack;
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

const web = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Starts the production build of the app on a loopback port against this stack. The build must
 * exist (`npm run build`). The app gets only the variables it needs. `port`: a fixed loopback port
 * (the local preview lab); a free one otherwise.
 */
export async function startApp(stack: Stack, { extraEnv = {} as Record<string, string>, port: fixedPort = undefined as number | undefined } = {}) {
  if (!existsSync(join(web, ".next/BUILD_ID"))) throw new Error("Run `npm run build` before the app-level tests");
  const port = fixedPort ?? await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production",
    // The test runner and its app use the same scratch filesystem for large media fixtures.
    TMPDIR: process.env.TMPDIR,
    BEACHHERO_DEPLOYMENT: "local", APP_ORIGIN: origin,
    BEACHHERO_DB_URL: stack.dataUrl, BEACHHERO_AUTH_DB_URL: stack.authUrl, BEACHHERO_MEDIA_ROOT: stack.mediaRoot,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET, BEACHHERO_TEST_SMTP_PORT: process.env.BEACHHERO_TEST_SMTP_PORT,
    // The server refuses uploads when less than this share of the media filesystem is free. The suites must not
    // depend on how full the machine running them is, so they ask for the smallest allowed reserve (5%); a test
    // of the guard itself passes its own value. The production default (20%) is untouched.
    BEACHHERO_MEDIA_RESERVE_PERCENT: process.env.BEACHHERO_TEST_RESERVE_PERCENT ?? "5",
    ...extraEnv,
  };
  // The production launch loads the HTTP timeout preload (the unit sets NODE_OPTIONS); so do the tests.
  env.NODE_OPTIONS = [`--require=${join(web, "scripts/http-timeouts.cjs")}`, extraEnv.NODE_OPTIONS].filter(Boolean).join(" ");
  const next = join(web, "node_modules/next/dist/bin/next");
  const child: ChildProcess = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: web, env, stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk: Buffer) => { log = (log + chunk).slice(-8_192); });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  for (let attempt = 0; ; attempt++) {
    if (child.exitCode !== null) throw new Error(`The app exited at startup:\n${log}`);
    try {
      const response = await fetch(origin, { redirect: "manual" });
      if (response.status < 500) break;
    } catch { /* not listening yet */ }
    if (attempt > 120) { child.kill("SIGKILL"); throw new Error(`The app did not become ready:\n${log}`); }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    origin,
    logTail: () => log,
    async stop() {
      child.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3_000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}
