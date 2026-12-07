import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { loopbackOrigin } from "./loopback-policy.ts";

type Env = Record<string, string | undefined>;

export function hostedRuntime(env: Env = process.env) {
  const deployment = env.BEACHHERO_DEPLOYMENT ?? "local";
  if (deployment !== "local" && deployment !== "hosted") {
    throw new Error("BEACHHERO_DEPLOYMENT must be local or hosted");
  }
  return deployment === "hosted";
}

export function httpsOrigin(value: string, setting: string) {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.href !== `${url.origin}/`) {
    throw new Error(`${setting} must be a bare HTTPS origin`);
  }
  return url.origin;
}

export function environmentOrigin(value: string, setting: string, env: Env = process.env) {
  if (hostedRuntime(env)) return httpsOrigin(value, setting);
  const origin = loopbackOrigin(value, setting);
  if (new URL(origin).hostname !== "127.0.0.1") throw new Error(`${setting} must use the private IPv4 preview`);
  return origin;
}

const LOGINS = ["bh_better_auth_app", "bh_app"] as const;
export type DatabaseLogin = (typeof LOGINS)[number];

function loopbackHost(host: string) {
  return host === "localhost" || host === "[::1]" || (host.startsWith("127.") && isIP(host) === 4);
}

/**
 * Connection options for one of the two application logins. The URL must name
 * that login and the beachhero database, and nothing else: no host or role
 * overrides in a query string. A PostgreSQL on this machine is reached over
 * loopback; any other host must present a verifiable certificate.
 */
export function databaseOptions(value: string, login: DatabaseLogin) {
  const url = URL.parse(value);
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.password ||
      decodeURIComponent(url.username) !== login || url.pathname !== "/beachhero" ||
      url.search || url.hash || url.port === "0") {
    throw new Error(`The database URL must use the ${login} login and the beachhero database`);
  }
  if (loopbackHost(url.hostname)) return { connectionString: url.href };
  return { connectionString: url.href, ssl: { rejectUnauthorized: true } };
}

export function identityDatabaseOptions(value: string) {
  return databaseOptions(value, "bh_better_auth_app");
}

export function validateHostedConfig(env: Env = process.env) {
  if (!hostedRuntime(env)) return;
  httpsOrigin(env.APP_ORIGIN ?? "", "APP_ORIGIN");
  identityDatabaseOptions(env.BEACHHERO_AUTH_DB_URL ?? "");
  databaseOptions(env.BEACHHERO_DB_URL ?? "", "bh_app");
  if (!(env.BEACHHERO_MEDIA_ROOT ?? "").startsWith("/")) throw new Error("BEACHHERO_MEDIA_ROOT must be an absolute path");
  if (env.BEACHHERO_MAIL_MODE !== "smtp") throw new Error("Hosted BeachHero requires SMTP mail mode");
  if (["BEACHHERO_TEST_SMTP_PORT"].some((name) => env[name])) throw new Error("Test credentials cannot be configured on hosted BeachHero");
  if (!/^[a-f0-9]{64}$/i.test(env.BEACHHERO_INGRESS_KEY ?? "")) {
    throw new Error("BEACHHERO_INGRESS_KEY must contain 32 random bytes encoded as hex");
  }
}

export function ingressClient(headers: Pick<Headers, "get">, env: Env = process.env): string | null {
  if (!hostedRuntime(env)) return "loopback";
  const expected = env.BEACHHERO_INGRESS_KEY ?? "";
  const supplied = headers.get("x-beachhero-ingress-key") ?? "";
  if (!/^[a-f0-9]{64}$/i.test(expected) || !/^[a-f0-9]{64}$/i.test(supplied) ||
      !timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(expected, "hex"))) return null;
  const address = headers.get("x-beachhero-client-ip") ?? "";
  if (address.length > 45 || address.includes("%")) return null;
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return null;
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
  return [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
}
