import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { betterAuthDatabaseUrl, loopbackOrigin } from "./loopback-policy.ts";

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

export function identityDatabaseOptions(value: string, env: Env = process.env) {
  if (!hostedRuntime(env)) return { connectionString: betterAuthDatabaseUrl(value).href };
  const url = URL.parse(value);
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.password ||
      !/^bh_better_auth_app(?:\.[a-z0-9]+)?$/.test(url.username) ||
      url.pathname !== "/postgres" || url.search || url.hash || url.port === "0") {
    throw new Error("BEACHHERO_AUTH_DB_URL must use the restricted app role on a TLS session connection");
  }
  // A constrained session connection keeps transaction locks on the correct backend.
  // The URL may not override certificate verification or pick another host or role.
  return { connectionString: url.href, ssl: { rejectUnauthorized: true } };
}

export function validateHostedConfig(env: Env = process.env) {
  if (!hostedRuntime(env)) return;
  const origin = httpsOrigin(env.APP_ORIGIN ?? "", "APP_ORIGIN");
  if (httpsOrigin(env.BEACHHERO_OIDC_ISSUER ?? "", "BEACHHERO_OIDC_ISSUER") !== origin) {
    throw new Error("The hosted issuer must be the HTTPS application origin");
  }
  httpsOrigin(env.NEXT_PUBLIC_SUPABASE_URL ?? "", "NEXT_PUBLIC_SUPABASE_URL");
  identityDatabaseOptions(env.BEACHHERO_AUTH_DB_URL ?? "", env);
  if (env.BEACHHERO_MAIL_MODE !== "smtp") throw new Error("Hosted BeachHero requires SMTP mail mode");
  if (["BEACHHERO_LOCAL_JWT_SECRET", "BEACHHERO_TOKEN_BRIDGE_ORIGIN", "BEACHHERO_TOKEN_BRIDGE_KEY",
    "BEACHHERO_READER_CLIENT_ID", "BEACHHERO_READER_CLIENT_SECRET", "BEACHHERO_TEST_SMTP_PORT"]
    .some((name) => env[name])) throw new Error("Local preview credentials cannot be configured on hosted BeachHero");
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

export function gatewayFetch(origin: string, transport: typeof fetch = fetch): typeof fetch {
  const pinned = httpsOrigin(origin, "Hosted Supabase gateway");
  return (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = URL.parse(request?.url ?? String(input), pinned);
    if (!url || url.origin !== pinned || url.protocol !== "https:" || url.username || url.password) {
      throw new Error("Hosted Supabase request must stay on its configured HTTPS origin");
    }
    return transport(request ?? url, { ...init, cache: "no-store", redirect: "error" });
  };
}
