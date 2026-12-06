import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { MAIL_ENV_KEYS } from "../../src/lib/better-auth/mail.ts";

export class PreviewLaunchError extends Error {}

const host = "127.0.0.1";
const publicKeys = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];
const sharedKeys = ["BEACHHERO_OIDC_ISSUER", "BEACHHERO_TOKEN_BRIDGE_ORIGIN"];
const bridgeClientKeys = ["BEACHHERO_TOKEN_BRIDGE_KEY", "BEACHHERO_READER_CLIENT_ID"];
const browserKeys = [...publicKeys, "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "APP_URL", "MAILPIT_URL",
  "BEACHHERO_AUTH_DB_URL", "BEACHHERO_READER_CLIENT_ID", "BEACHHERO_READER_CLIENT_SECRET", "BEACHHERO_FIXTURE_JWT_SECRET"];
const launchKeys = {
  build: publicKeys,
  setup: [...publicKeys, ...sharedKeys, "APP_ORIGIN", "SUPABASE_DB_URL", "BEACHHERO_TEST_SMTP_PORT"],
  app: [...publicKeys, ...sharedKeys, ...bridgeClientKeys, "APP_ORIGIN", "BEACHHERO_AUTH_DB_URL",
    "BETTER_AUTH_SECRET", "BEACHHERO_TEST_SMTP_PORT", "BEACHHERO_READER_CLIENT_SECRET"],
  bridge: [...sharedKeys, ...bridgeClientKeys, "BEACHHERO_LOCAL_JWT_SECRET"],
  // Roles used only by --checks, each for one disposable verification process.
  sql: ["PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD"],
  reader: [...publicKeys, "SUPABASE_SERVICE_ROLE_KEY"],
  hostedCheck: [...publicKeys, "SUPABASE_DB_URL", "BEACHHERO_FIXTURE_JWT_SECRET"],
  lifecycle: [...publicKeys, "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "APP_URL", "APP_ORIGIN",
    "BEACHHERO_OIDC_ISSUER", "BEACHHERO_AUTH_DB_URL", "BETTER_AUTH_SECRET", "BEACHHERO_TEST_SMTP_PORT",
    "SUPABASE_MEDIA_READER_EMAIL", "SUPABASE_MEDIA_READER_PASSWORD", "REQUIRE_FFPROBE", "BEACHHERO_FIXTURE_JWT_SECRET"],
  browser: browserKeys,
  mobileBrowser: [...browserKeys, "APP_ORIGIN", "BEACHHERO_OIDC_ISSUER", "BETTER_AUTH_SECRET",
    "BEACHHERO_TEST_SMTP_PORT"],
};
// Settings the operator may inject. Only the app process receives them: the Maps
// browser key, and the real-mail settings, which --checks and every test process never get.
export const MAPS_KEY = "NEXT_PUBLIC_GOOGLE_MAPS_API_KEY";
const optionalKeys: Partial<Record<keyof typeof launchKeys, string[]>> = { app: [MAPS_KEY, ...MAIL_ENV_KEYS] };
type Role = keyof typeof launchKeys;
type Env = Record<string, string | undefined>;

export function assertCleanParent(names: string[]) {
  // Node's child-process debug output can include the explicitly passed env.
  if (names.includes("NODE_DEBUG")) {
    throw new PreviewLaunchError("Unset NODE_DEBUG before starting the local preview");
  }
  const operator = /^(?:(?:SUPABASE_|BEACHHERO_)?(?:SERVICE(?:_ROLE)?_KEY|SERVICE_ROLE|SECRET_KEY|(?:LOCAL_)?JWT_SECRET|DB_URL|DB_PASSWORD)|SUPABASE_ACCESS_TOKEN|(?:GOTRUE|PGRST)_JWT_SECRET|(?:DATABASE|POSTGRES)(?:_[A-Z0-9]+)*_(?:URL|PASSWORD)|PG(?:PASSWORD|PASSFILE|SERVICE|SERVICEFILE))$/i;
  if (names.some((name) => operator.test(name))) {
    throw new PreviewLaunchError("Start this preview from a shell without operator credentials");
  }
}

export function childEnvironment(role: Role, config: Env, path: string): NodeJS.ProcessEnv {
  const keys = launchKeys[role];
  const allowed = [...keys, ...optionalKeys[role] ?? []];
  if (Object.keys(config).some((key) => !allowed.includes(key) || !config[key]) || keys.some((key) => !config[key])) {
    throw new PreviewLaunchError(`Unexpected or missing ${role} configuration`);
  }
  return { ...config, PATH: path, ...(role === "build" || role === "app" ? { NEXT_TELEMETRY_DISABLED: "1" } : {}) };
}

export async function assertNoNextEnvFiles(web: string) {
  // Next loads these after process creation, outside the environment allowlist.
  for (const name of [".env.production.local", ".env.local", ".env.production", ".env"]) {
    const exists = await lstat(join(web, name)).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    });
    if (exists) throw new PreviewLaunchError(`The isolated preview requires a worktree without ${name}`);
  }
}

export function previewPorts(appArg = "38467", baseArg = "64920") {
  const app = Number(appArg);
  const base = Number(baseArg);
  const ports = { app, bridge: app + 1, api: base + 1, db: base + 2, inbox: base + 4, smtp: base + 5 };
  const used = Object.values(ports);
  if (![appArg, baseArg].every((arg) => /^\d{4,5}$/.test(arg)) ||
      used.some((port) => port < 1024 || port > 65535 || port === 54321 || port === 54322) ||
      new Set(used).size !== used.length) {
    throw new PreviewLaunchError("Pass distinct non-default preview ports as APP_PORT and SUPABASE_PORT_BASE");
  }
  return ports;
}

export type Ports = ReturnType<typeof previewPorts>;
export const localOrigin = (port: number) => `http://${host}:${port}`;

export function previewSupabaseConfig(source: string, project: string, ports: Ports, hostedCheck = false) {
  const changes = [
    ['project_id = "BeachHero"', `project_id = "${project}"`],
    ["port = 54321\n", `port = ${ports.api}\n`],
    ["port = 54322\n", `port = ${ports.db}\n`],
    ["port = 54324\n", `port = ${ports.inbox}\n`],
    ["# smtp_port = 54325\n", `smtp_port = ${ports.smtp}\n`],
    ['site_url = "http://127.0.0.1:3000"', `site_url = "${localOrigin(ports.app)}"`],
    ['additional_redirect_urls = ["http://127.0.0.1:3000/auth/callback", "http://localhost:3000/auth/callback"]',
      `additional_redirect_urls = ["${localOrigin(ports.app)}/auth/link-existing/callback"]`],
  ];
  if (hostedCheck) {
    // Pro supports the native access-token hook. Better Auth owns password decisions.
    const hook = "[auth.hook.password_verification_attempt]\nenabled = ";
    changes.push([hook + "true", hook + "false"]);
  }
  for (const [before, after] of changes) {
    if (source.split(before).length !== 2) throw new PreviewLaunchError("The repository Supabase config has changed");
    source = source.replace(before, after);
  }
  // Migrations establish the schema. Synthetic accounts are provisioned later.
  const seed = /(\[db\.seed\][^[]*?\nenabled = )true\b/;
  if (!seed.test(source)) throw new PreviewLaunchError("The repository Supabase seed config has changed");
  return source.replace(seed, "$1false");
}

export function assertLoopbackNetwork(details: string) {
  if (details.trim() !== "bridge|false|127.0.0.1|nat|") {
    throw new PreviewLaunchError("The dedicated Docker network must bind IPv4 loopback with IPv6 disabled");
  }
}

type ContainerPort = { HostIp: string; HostPort: string };

export function assertLoopbackBindings(metadata: string, network: string, project: string, ports: Ports) {
  const expected = new Map([
    [`/supabase_db_${project}:5432/tcp`, ports.db],
    [`/supabase_kong_${project}:8000/tcp`, ports.api],
    [`/supabase_inbucket_${project}:8025/tcp`, ports.inbox],
    [`/supabase_inbucket_${project}:1025/tcp`, ports.smtp],
  ]);
  for (const line of metadata.trim().split("\n")) {
    const [namePart, modePart, networkCount, bindingsPart] = line.split("|");
    const name: string = JSON.parse(namePart);
    const mode: string = JSON.parse(modePart);
    const bindings: Record<string, ContainerPort[] | null> = JSON.parse(bindingsPart);
    if (mode !== network || networkCount !== "1" || !name.endsWith(`_${project}`)) {
      throw new PreviewLaunchError("A preview container is outside its dedicated Docker network");
    }
    for (const [internal, bindingsForPort] of Object.entries(bindings ?? {})) {
      for (const binding of bindingsForPort ?? []) {
        const key = `${name}:${internal}`;
        if (binding.HostIp !== host || expected.get(key)?.toString() !== binding.HostPort) {
          throw new PreviewLaunchError("An unexpected or non-loopback Docker port was published");
        }
        expected.delete(key);
      }
    }
  }
  if (expected.size) throw new PreviewLaunchError("Required loopback Docker ports were not published");
}
