// The one-shot verification behind `launch-better-auth-preview.mts --checks`.
// Every process gets only the variables its role needs.
import { spawn } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { boundedDiagnostics, maskSecrets } from "./diagnostics.mts";
import { childEnvironment, PreviewLaunchError } from "./preview-launch-policy.mts";

// Output is streamed, sanitized and bounded, so a failing test is visible. The
// child leads its own process group, so an interrupt also stops the test
// runner's workers.
function runCheck(
  label: string, command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal,
) {
  signal.throwIfAborted();
  console.log(`--- ${label} ---`);
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const streams = ([[child.stdout, process.stdout], [child.stderr, process.stderr]] as const).map(([from, to]) => {
      const diagnostics = boundedDiagnostics((line) => to.write(`${line}\n`));
      from?.on("data", diagnostics.push);
      return { from, diagnostics };
    });
    let lingering: NodeJS.Timeout | undefined;
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group has already exited.
      }
    };
    signal.addEventListener("abort", kill, { once: true });
    let settled = false;
    const settle = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(lingering);
      for (const { diagnostics } of streams) diagnostics.end();
      signal.removeEventListener("abort", kill);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else reject(new PreviewLaunchError(`${label} failed`));
    };
    child.once("error", () => settle(null));
    // A leftover grandchild can hold the pipes open after the check has ended.
    child.once("exit", () => {
      lingering = setTimeout(() => {
        kill();
        for (const { from } of streams) from?.destroy();
      }, 5_000);
    });
    child.once("close", settle);
  });
}

export function runSqlChecks(database: URL, file: string, path: string, signal: AbortSignal) {
  const env = childEnvironment("sql", {
    PGHOST: database.hostname, PGPORT: database.port, PGDATABASE: "postgres",
    PGUSER: decodeURIComponent(database.username), PGPASSWORD: decodeURIComponent(database.password),
  }, path);
  return runCheck("SQL policy tests", "psql",
    ["--no-psqlrc", "--no-password", "--set=ON_ERROR_STOP=1", "--file", file], "/", env, signal);
}

export function runHostedChecks(file: string, appPort: number, web: string,
  config: Record<string, string | undefined>, path: string, signal: AbortSignal) {
  const env = { ...childEnvironment("hostedCheck", config, path), HOME: process.env.HOME };
  return runCheck("Hosted synthetic rehearsal", process.execPath, ["--experimental-strip-types", file, String(appPort)], web, env, signal);
}

type AppChecks = {
  web: string; privateDir: string; path: string; home: string | undefined; signal: AbortSignal;
  publicConfig: Record<string, string>; appConfig: Record<string, string | undefined>;
  appOrigin: string; inboxOrigin: string; databaseUrl: string; serviceKey: string; fixtureSigningKey: string; shakaFault: string;
};

export async function runAppChecks(options: AppChecks) {
  const { web, privateDir, path, home, signal, publicConfig, appConfig, appOrigin, inboxOrigin } = options;
  const operator = { ...publicConfig, SUPABASE_SERVICE_ROLE_KEY: options.serviceKey };
  const environment = (role: "reader" | "lifecycle" | "browser" | "mobileBrowser", config: Record<string, string | undefined>) =>
    // npm and Playwright locate their caches through HOME.
    ({ ...childEnvironment(role, config, path), HOME: home });
  const script = (name: string) => ["--experimental-strip-types", join(web, "scripts", name)];

  const readerFile = join(privateDir, "reader.env");
  await runCheck("Media reader fixture", process.execPath,
    [...script("create-media-reader-fixture.mts"), readerFile], web, environment("reader", operator), signal);
  const reader = parseEnv((await readFile(readerFile, "utf8")).replace(/^export /gm, ""));
  await unlink(readerFile);
  maskSecrets(reader.SUPABASE_MEDIA_READER_PASSWORD);

  const lifecycle = environment("lifecycle", {
    ...operator, ...reader, SUPABASE_DB_URL: options.databaseUrl, BEACHHERO_FIXTURE_JWT_SECRET: options.fixtureSigningKey, APP_URL: appOrigin, REQUIRE_FFPROBE: "1",
    APP_ORIGIN: appConfig.APP_ORIGIN, BEACHHERO_OIDC_ISSUER: appConfig.BEACHHERO_OIDC_ISSUER,
    BEACHHERO_AUTH_DB_URL: appConfig.BEACHHERO_AUTH_DB_URL, BETTER_AUTH_SECRET: appConfig.BETTER_AUTH_SECRET,
    BEACHHERO_TEST_SMTP_PORT: appConfig.BEACHHERO_TEST_SMTP_PORT,
  });
  await runCheck("Lifecycle tests", process.execPath,
    [...script("require-all-tests.mts"), "test:integration"], web, lifecycle, signal);

  const browserConfig = {
    ...operator, SUPABASE_DB_URL: options.databaseUrl, BEACHHERO_FIXTURE_JWT_SECRET: options.fixtureSigningKey, APP_URL: appOrigin, MAILPIT_URL: inboxOrigin,
    BEACHHERO_AUTH_DB_URL: appConfig.BEACHHERO_AUTH_DB_URL,
    BEACHHERO_READER_CLIENT_ID: appConfig.BEACHHERO_READER_CLIENT_ID,
    BEACHHERO_READER_CLIENT_SECRET: appConfig.BEACHHERO_READER_CLIENT_SECRET,
  };
  const browserEnv = { ...environment("browser", browserConfig), BEACHHERO_TEST_SHAKA_FAULT: options.shakaFault };
  // The Node test runner provisions a disposable Better Auth session for the
  // duration workflow. launchTestBrowser excludes its credentials from Chromium.
  const mobileBrowserEnv = {
    ...environment("mobileBrowser", { ...browserConfig, APP_ORIGIN: appConfig.APP_ORIGIN,
      BEACHHERO_OIDC_ISSUER: appConfig.BEACHHERO_OIDC_ISSUER, BETTER_AUTH_SECRET: appConfig.BETTER_AUTH_SECRET,
      BEACHHERO_TEST_SMTP_PORT: appConfig.BEACHHERO_TEST_SMTP_PORT }),
    BEACHHERO_TEST_SHAKA_FAULT: options.shakaFault,
  };
  await runCheck("Real upload and publication limits", process.execPath,
    [...script("require-all-tests.mts"), "test:browser:publication"], web, browserEnv, signal);
  await runCheck("Mobile browser tests", process.execPath,
    [...script("require-all-tests.mts"), "test:browser"], web, mobileBrowserEnv, signal);

  // Only this runner owns the disposable project and its mail counters.
  // Give each suite an independent allowance without changing app limits.
  const auth = new URL(appConfig.BEACHHERO_AUTH_DB_URL ?? "");
  const renewMailAllowance = () => runCheck("New mail allowance", "psql",
    ["--no-psqlrc", "--no-password", "--set=ON_ERROR_STOP=1", "--command=delete from better_auth.auth_budget"], "/",
    childEnvironment("sql", {
      PGHOST: auth.hostname, PGPORT: auth.port, PGDATABASE: "postgres",
      PGUSER: decodeURIComponent(auth.username), PGPASSWORD: decodeURIComponent(auth.password),
    }, path), signal);
  await runCheck("Homepage weekly clips browser tests", process.execPath,
    [...script("require-all-tests.mts"), "test:browser:landing"], web, browserEnv, signal);
  await renewMailAllowance();
  await runCheck("Beach map browser tests", process.execPath,
    [...script("require-all-tests.mts"), "test:browser:beach"], web, browserEnv, signal);
  await renewMailAllowance();
  await runCheck("Language browser tests", process.execPath,
    [...script("require-all-tests.mts"), "test:browser:language"], web, browserEnv, signal);
  await renewMailAllowance();
  await runCheck("Public profile browser tests", process.execPath,
    [...script("require-all-tests.mts"), "test:browser:profiles"], web, browserEnv, signal);
}
