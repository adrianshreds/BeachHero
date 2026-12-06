import { execFile, spawn, type ExecFileOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";
import { betterAuthDatabaseUrl, fixtureDatabaseUrl } from "../src/lib/loopback-policy.ts";
import {
  assertCleanParent, assertLoopbackBindings, assertLoopbackNetwork, assertNoNextEnvFiles, childEnvironment,
  localOrigin, MAPS_KEY, PreviewLaunchError, previewPorts, previewSupabaseConfig,
} from "./lib/preview-launch-policy.mts";
import {
  cleanupPreview, previewErrorMessage, PreviewLaunchInterrupted, previewNetworkLabel, runWithPreviewCleanup,
  type PreviewResources, type PreviewRuntime,
} from "./lib/preview-launch-cleanup.mts";
import { logTail, maskSecrets, redactSecrets, sanitizeLine } from "./lib/diagnostics.mts";
import { MAIL_ENV_KEYS, MailConfigError, parseMailConfig } from "../src/lib/better-auth/mail.ts";
import { runAppChecks, runHostedChecks, runSqlChecks } from "./lib/preview-checks.mts";

const execute = promisify(execFile);
const web = fileURLToPath(new URL("../", import.meta.url));
const supabase = fileURLToPath(new URL("../../../supabase/", import.meta.url));
const tooling = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", DOCKER_HOST: "unix:///var/run/docker.sock" };
const next = join(web, "node_modules/next/dist/bin/next");

async function run(
  command: string, args: string[], label: string, cwd: string, env: NodeJS.ProcessEnv,
  limits: Pick<ExecFileOptions, "signal" | "timeout">,
) {
  try {
    return (await execute(command, args, { cwd, env, ...limits, killSignal: "SIGKILL" })).stdout;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError" && limits.signal?.aborted) {
      throw limits.signal.reason;
    }
    // CLI errors can include command output, URLs and credentials.
    throw new PreviewLaunchError(`${label} failed`);
  }
}

// Without a log file the runtime's output is dropped, except lines the app itself
// marks as operator notices ("[mail] ..." carries a category and nothing else).
function startRuntime(
  name: PreviewRuntime["name"], args: string[], env: NodeJS.ProcessEnv, log?: string, notices = false,
): PreviewRuntime {
  const output = log ? openSync(log, "w", 0o600) : "ignore";
  const child = spawn(process.execPath, args, {
    cwd: web, env, stdio: notices && !log ? ["ignore", "pipe", "pipe"] : ["ignore", output, output],
  });
  if (typeof output === "number") closeSync(output);
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    createInterface({ input: stream }).on("line", (line) => {
      if (/^\[mail\] sign-in email not sent: (?:connect|auth|rejected|timeout|tls|other|not-allowed)$/.test(line)) console.log(sanitizeLine(line));
    });
  }
  let finished = false;
  const exited = new Promise<void>((resolve) => {
    const settled = () => {
      finished = true;
      resolve();
    };
    child.on("error", () => {
      if (child.pid === undefined) settled();
    });
    child.once("exit", settled);
  });
  return { name, child, exited, hasExited: () => finished };
}

async function isReady(url: string, status: number) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(1_000) }).catch(() => null);
  await response?.body?.cancel();
  return response?.status === status;
}

async function launch() {
  assertCleanParent(Object.keys(process.env));
  // --checks runs the SQL, lifecycle and browser suites once, then removes the stack.
  const hostedChecks = process.argv[2] === "--hosted-checks";
  const checks = hostedChecks || process.argv[2] === "--checks";
  const portArgs = process.argv.slice(checks ? 3 : 2);
  if (portArgs.length > 2) {
    throw new PreviewLaunchError("Usage: launch-better-auth-preview.mts [--checks | --hosted-checks] [APP_PORT SUPABASE_PORT_BASE]");
  }
  const ports = previewPorts(portArgs[0], portArgs[1]);
  if (hostedChecks && (ports.app > 65_531 || [ports.api, ports.db, ports.inbox, ports.smtp]
    .some((port) => port >= ports.app + 2 && port <= ports.app + 4))) {
    throw new PreviewLaunchError("Reserve app port +2,+3 and +4 for the hosted test's TLS fixtures");
  }
  // Real-mail settings come only from this shell's private environment, go only to
  // the app process and are checked here, before anything is started. --checks
  // always uses the synthetic inbox, whatever this shell holds.
  const requested = Object.fromEntries(MAIL_ENV_KEYS.flatMap((name) => process.env[name] ? [[name, process.env[name]]] : []));
  if (checks && Object.keys(requested).length) console.log("Ignoring real-mail settings: --checks uses only the synthetic inbox");
  const mailEnv: Record<string, string> = checks ? {} : requested;
  try {
    const mail = parseMailConfig({ ...mailEnv, BEACHHERO_TEST_SMTP_PORT: String(ports.smtp) });
    if (mail.mode === "smtp" && mail.allowed) {
      redactSecrets(mail.host, mail.user, mail.pass, mail.from, mail.caFile, ...mail.allowed);
      console.log(`Real mail: smtp mode, ${mail.allowed.size} approved recipient${mail.allowed.size === 1 ? "" : "s"}`);
    }
  } catch (error) {
    if (error instanceof MailConfigError) throw new PreviewLaunchError(error.message);
    throw error;
  }
  let checksPassed = false;
  await assertNoNextEnvFiles(web);
  const project = `bhpreview${randomBytes(6).toString("hex")}`;
  const network = `${project}-loopback`;
  const privateDir = await mkdtemp("/tmp/beachhero-auth-preview-");
  const scope = { project, network, privateDir };
  const resources: PreviewResources = { runtimes: [], network: "idle", stack: "idle" };
  const controller = new AbortController();
  const stop = () => controller.abort(new PreviewLaunchInterrupted());
  const limits = (timeout?: number) => timeout === undefined ? { signal: controller.signal } : { timeout };
  const docker = (args: string[], label: string, timeout?: number) =>
    run("docker", args, label, privateDir, tooling, limits(timeout));
  const cli = (args: string[], label: string, timeout?: number) =>
    run("supabase", ["--workdir", privateDir, "--network-id", network, ...args], label, privateDir, tooling, limits(timeout));
  const node = (args: string[], label: string, env: NodeJS.ProcessEnv) =>
    run(process.execPath, args, label, web, env, limits());

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const stopped = new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve(), { once: true }));

  const start = async () => {
    await mkdir(join(privateDir, "supabase"));
    await cp(join(supabase, "migrations"), join(privateDir, "supabase/migrations"), { recursive: true });
    const config = previewSupabaseConfig(await readFile(join(supabase, "config.toml"), "utf8"), project, ports, hostedChecks);
    await writeFile(join(privateDir, "supabase/config.toml"), config, { mode: 0o600 });
    const dockerInfo = await docker(["info", "--format", "{{.OSType}}|{{.ServerVersion}}"], "Local Docker check");
    const [platform, version] = dockerInfo.trim().split("|");
    const major = Number(version?.split(".")[0]);
    if (platform !== "linux" || !Number.isInteger(major) || major < 28) {
      throw new PreviewLaunchError("This preview requires local Linux Docker Engine 28 or newer");
    }
    if ((await cli(["--version"], "Supabase CLI version check")).trim() !== "2.122.0") {
      throw new PreviewLaunchError("Use Supabase CLI 2.122.0 for the verified loopback startup path");
    }
    console.log(`Disposable project ${project} on network ${network}
Private work directory ${privateDir}`);
    resources.network = "pending";
    await docker(["network", "create", "--driver", "bridge", "--ipv6=false",
      "--label", previewNetworkLabel(project), "--opt", "com.docker.network.bridge.host_binding_ipv4=127.0.0.1",
      "--opt", "com.docker.network.bridge.gateway_mode_ipv4=nat", network], "Loopback network creation");
    resources.network = "complete";
    const verifyNetwork = async () => assertLoopbackNetwork(await docker(["network", "inspect", network, "--format",
      '{{.Driver}}|{{.EnableIPv6}}|{{index .Options "com.docker.network.bridge.host_binding_ipv4"}}|'
        + '{{index .Options "com.docker.network.bridge.gateway_mode_ipv4"}}|'
        + '{{index .Options "com.docker.network.bridge.trusted_host_interfaces"}}'], "Loopback network check"));
    await verifyNetwork();
    if (controller.signal.aborted) return;

    console.log("Starting a fresh Supabase project on the dedicated loopback network");
    // Start always uses the verified network. The database reset command
    // recreates a container through a different path and is never used here.
    resources.stack = "pending";
    await cli(["start", "-x", "studio,edge-runtime,logflare,vector"], "Supabase startup");
    resources.stack = "complete";
    await verifyNetwork();
    const [networkContainers, projectContainers] = await Promise.all([
      docker(["ps", "--all", "--filter", `network=${network}`, "--format", "{{.ID}}"], "Preview network container check"),
      docker(["ps", "--all", "--filter", `label=com.supabase.cli.project=${project}`, "--format", "{{.ID}}"], "Supabase project container check"),
    ]);
    const containers = [...new Set((networkContainers + projectContainers).trim().split("\n").filter(Boolean))];
    if (!containers.length) throw new PreviewLaunchError("The disposable project has no containers");
    const bindings = await docker(["inspect", "--format",
      "{{json .Name}}|{{json .HostConfig.NetworkMode}}|{{len .NetworkSettings.Networks}}|{{json .NetworkSettings.Ports}}",
      ...containers], "Published binding check");
    assertLoopbackBindings(bindings, network, project, ports);
    console.log("Verified API, database, inbox and SMTP bindings on IPv4 loopback");
    if (controller.signal.aborted) return;

    // Status is read only after checking bindings. Its captured output is
    // parsed as data, never sourced or written out as a credential dump.
    const { API_URL, PUBLISHABLE_KEY, DB_URL, JWT_SECRET, SERVICE_ROLE_KEY } =
      parseEnv(await cli(["status", "-o", "env"], "Local Supabase status"));
    maskSecrets(SERVICE_ROLE_KEY, JWT_SECRET, DB_URL);
    const database = fixtureDatabaseUrl(DB_URL ?? "");
    if (API_URL !== localOrigin(ports.api) || !PUBLISHABLE_KEY?.startsWith("sb_publishable_") ||
        database.hostname !== "127.0.0.1" || database.port !== String(ports.db) ||
        database.username !== "postgres" || !JWT_SECRET) {
      throw new PreviewLaunchError("Unexpected credentials or origins for the disposable Supabase project");
    }
    const publicConfig = { NEXT_PUBLIC_SUPABASE_URL: API_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY };
    if (checks) {
      if (!SERVICE_ROLE_KEY) throw new PreviewLaunchError("The disposable stack reported no service role key");
      // Policy tests see the freshly migrated database, before any fixtures.
      await runSqlChecks(database, join(supabase, "tests/scaled_back_mvp.sql"), tooling.PATH, controller.signal);
    }
    if (hostedChecks) {
      await runHostedChecks(join(web, "scripts/hosted-rehearsal.mts"), ports.app, web, {
        ...publicConfig, SUPABASE_DB_URL: DB_URL, BEACHHERO_FIXTURE_JWT_SECRET: JWT_SECRET,
      }, tooling.PATH, controller.signal);
      checksPassed = true;
      return;
    }
    const appOrigin = localOrigin(ports.app);
    const bridgeOrigin = localOrigin(ports.bridge);
    const sharedConfig = {
      ...publicConfig, APP_ORIGIN: appOrigin, BEACHHERO_OIDC_ISSUER: appOrigin,
      BEACHHERO_TOKEN_BRIDGE_ORIGIN: bridgeOrigin, BEACHHERO_TEST_SMTP_PORT: String(ports.smtp),
    };
    const previewFile = join(privateDir, "app.env");
    const setupEnv = childEnvironment("setup", { ...sharedConfig, SUPABASE_DB_URL: DB_URL }, tooling.PATH);
    await node(["--import", "tsx", join(web, "scripts/setup-better-auth-preview.mts"), previewFile], "Synthetic fixture setup", setupEnv);
    const appConfig = parseEnv(await readFile(previewFile, "utf8"));
    // Register the generated secrets before any later step can log or fail.
    const authDb = appConfig.BEACHHERO_AUTH_DB_URL ?? "";
    maskSecrets(authDb, URL.canParse(authDb) ? new URL(authDb).password : undefined, appConfig.BETTER_AUTH_SECRET,
      appConfig.BEACHHERO_TOKEN_BRIDGE_KEY, appConfig.BEACHHERO_READER_CLIENT_SECRET);
    await unlink(previewFile);
    if (betterAuthDatabaseUrl(appConfig.BEACHHERO_AUTH_DB_URL ?? "").port !== String(ports.db) ||
        Object.entries(sharedConfig).some(([key, value]) => appConfig[key] !== value)) {
      throw new PreviewLaunchError("The app environment belongs to a different preview stack");
    }
    // Verification never uses a real key: its browser tests stand in for Google.
    const mapsKey = checks ? "synthetic-maps-test-key" : process.env[MAPS_KEY];
    maskSecrets(checks ? undefined : mapsKey);
    const appEnv = childEnvironment("app", { ...appConfig, ...mailEnv, ...(mapsKey ? { [MAPS_KEY]: mapsKey } : {}) }, tooling.PATH);
    const bridgeEnv = childEnvironment("bridge", {
      BEACHHERO_OIDC_ISSUER: appOrigin,
      BEACHHERO_TOKEN_BRIDGE_ORIGIN: bridgeOrigin,
      BEACHHERO_TOKEN_BRIDGE_KEY: appConfig.BEACHHERO_TOKEN_BRIDGE_KEY,
      BEACHHERO_READER_CLIENT_ID: appConfig.BEACHHERO_READER_CLIENT_ID,
      BEACHHERO_LOCAL_JWT_SECRET: JWT_SECRET,
    }, tooling.PATH);

    if (controller.signal.aborted) return;
    console.log("Building the preview with public Supabase settings");
    await assertNoNextEnvFiles(web);
    await node([next, "build"], "Preview production build", childEnvironment("build", publicConfig, tooling.PATH));
    if (controller.signal.aborted) return;
    await assertNoNextEnvFiles(web);
    const shakaFault = join(privateDir, "shaka-read-fault.json");
    const appPreloads: string[] = [];
    if (checks) {
      await writeFile(shakaFault, "null", { mode: 0o600 });
      const preload = new URL("./lib/shaka-read-fault.mjs", import.meta.url);
      preload.searchParams.set("fixture", shakaFault);
      appPreloads.push("--import", preload.href);
    }
    const logs = checks ? { app: join(privateDir, "app.log"), bridge: join(privateDir, "bridge.log") } : undefined;
    const bridge = startRuntime("bridge", ["--import", "tsx", join(web, "scripts/local-token-bridge.mts")], bridgeEnv, logs?.bridge);
    resources.runtimes.push(bridge);
    const app = startRuntime("app", [...appPreloads, next, "start", "--hostname", "127.0.0.1", "--port", String(ports.app)], appEnv, logs?.app, !checks);
    resources.runtimes.push(app);
    const ended = Promise.race(resources.runtimes.map((runtime) => runtime.exited)).then(() => {
      if (!controller.signal.aborted) throw new PreviewLaunchError("A local preview process exited");
    });

    const ready = async () => {
      // Shared CI runners start more slowly than a developer machine.
      for (let attempt = 0; attempt < (checks ? 240 : 40) && !controller.signal.aborted; attempt++) {
        if (await isReady(bridgeOrigin, 404) && await isReady(appOrigin, 200)) return;
        await delay(250);
      }
      if (!controller.signal.aborted) throw new PreviewLaunchError("The loopback preview did not become ready");
    };
    try {
      await Promise.race([ready(), ended, stopped]);
      if (controller.signal.aborted) return;
      console.log(`Preview ${appOrigin}\nTest inbox ${localOrigin(ports.inbox)}`);
      if (!checks) {
        await Promise.race([ended, stopped]);
        return;
      }
      await Promise.race([runAppChecks({
        web, privateDir, path: tooling.PATH, home: process.env.HOME, signal: controller.signal,
        publicConfig, appConfig, appOrigin, inboxOrigin: localOrigin(ports.inbox),
        databaseUrl: DB_URL!, serviceKey: SERVICE_ROLE_KEY!, fixtureSigningKey: JWT_SECRET, shakaFault,
      }), ended, stopped]);
      checksPassed = !controller.signal.aborted;
    } finally {
      // Print before cleanup removes the private directory that holds the logs.
      for (const [name, file] of Object.entries(logs ?? {})) {
        console.log(`--- ${name} log ---\n${await logTail(file)}`);
      }
    }
  };

  try {
    const code = await runWithPreviewCleanup(scope, start, () => {
      stop();
      return cleanupPreview(scope, resources, {
        cli, docker,
        remove: async (path, recursive) => {
          await run("/bin/rm", [recursive ? "-rf" : "-f", "--", path],
            "Private file cleanup", web, { PATH: tooling.PATH }, limits(5_000));
        },
      });
    }, console.error);
    // An interrupted or partial run is never a passing verification.
    if (checks && !checksPassed) {
      console.error("Verification did not complete");
      return 1;
    }
    if (checks && code === 0) console.log(hostedChecks ? "Verification passed: SQL policies and hosted synthetic rehearsal"
      : "Verification passed: SQL policies, lifecycle and browser suites, with no skipped tests");
    return code;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

try {
  process.exitCode = await launch();
} catch (error) {
  console.error(previewErrorMessage(error));
  process.exitCode = 1;
}
