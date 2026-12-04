// The one-shot verification behind `launch-better-auth-preview.mts --checks`.
// Every process gets only the variables its role needs.
import { spawn } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { childEnvironment, PreviewLaunchError } from "./preview-launch-policy.mts";

// GitHub redacts these from every later log line. Elsewhere nothing is printed.
export function maskInActions(...values: string[]) {
  if (process.env.GITHUB_ACTIONS !== "true") return;
  for (const value of values) console.log(`::add-mask::${value}`);
}

// Output is streamed so a failing test is visible. The child leads its own
// process group, so an interrupt also stops the test runner's workers.
function runCheck(
  label: string, command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal,
) {
  signal.throwIfAborted();
  console.log(`--- ${label} ---`);
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "inherit", "inherit"], detached: true });
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group has already exited.
      }
    };
    signal.addEventListener("abort", kill, { once: true });
    const settle = (code: number | null) => {
      signal.removeEventListener("abort", kill);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else reject(new PreviewLaunchError(`${label} failed`));
    };
    child.once("error", () => settle(null));
    child.once("exit", settle);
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

type AppChecks = {
  web: string; privateDir: string; path: string; home: string | undefined; signal: AbortSignal;
  publicConfig: Record<string, string>; appConfig: Record<string, string | undefined>;
  appOrigin: string; inboxOrigin: string; databaseUrl: string; serviceKey: string;
};

export async function runAppChecks(options: AppChecks) {
  const { web, privateDir, path, home, signal, publicConfig, appConfig, appOrigin, inboxOrigin } = options;
  const operator = { ...publicConfig, SUPABASE_SERVICE_ROLE_KEY: options.serviceKey };
  const environment = (role: "reader" | "lifecycle" | "browser", config: Record<string, string | undefined>) =>
    // npm and Playwright locate their caches through HOME.
    ({ ...childEnvironment(role, config, path), HOME: home });
  const script = (name: string) => ["--experimental-strip-types", join(web, "scripts", name)];

  const readerFile = join(privateDir, "reader.env");
  await runCheck("Media reader fixture", process.execPath,
    [...script("create-media-reader-fixture.mts"), readerFile], web, environment("reader", operator), signal);
  const reader = parseEnv((await readFile(readerFile, "utf8")).replace(/^export /gm, ""));
  await unlink(readerFile);
  maskInActions(reader.SUPABASE_MEDIA_READER_PASSWORD!);

  const lifecycle = environment("lifecycle", {
    ...operator, ...reader, SUPABASE_DB_URL: options.databaseUrl, APP_URL: appOrigin, REQUIRE_FFPROBE: "1",
    APP_ORIGIN: appConfig.APP_ORIGIN, BEACHHERO_OIDC_ISSUER: appConfig.BEACHHERO_OIDC_ISSUER,
    BEACHHERO_AUTH_DB_URL: appConfig.BEACHHERO_AUTH_DB_URL, BETTER_AUTH_SECRET: appConfig.BETTER_AUTH_SECRET,
    BEACHHERO_TEST_SMTP_PORT: appConfig.BEACHHERO_TEST_SMTP_PORT,
  });
  await runCheck("Lifecycle tests", process.execPath,
    [...script("require-all-tests.mts"), "test:integration"], web, lifecycle, signal);

  const browser = environment("browser", {
    ...operator, SUPABASE_DB_URL: options.databaseUrl, APP_URL: appOrigin, MAILPIT_URL: inboxOrigin,
    BEACHHERO_AUTH_DB_URL: appConfig.BEACHHERO_AUTH_DB_URL,
    BEACHHERO_READER_CLIENT_ID: appConfig.BEACHHERO_READER_CLIENT_ID,
    BEACHHERO_READER_CLIENT_SECRET: appConfig.BEACHHERO_READER_CLIENT_SECRET,
  });
  await runCheck("Mobile browser tests", process.execPath,
    [...script("require-all-tests.mts"), "test:browser"], web, browser, signal);
}
