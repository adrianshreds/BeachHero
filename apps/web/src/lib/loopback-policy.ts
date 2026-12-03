import { isIP } from "node:net";

function isLoopbackHost(host: string): boolean {
  return host.toLowerCase() === "localhost" || host === "[::1]" || (host.startsWith("127.") && isIP(host) === 4);
}

export function loopbackOrigin(value: string, setting: string): string {
  const url = URL.parse(value);
  if (url?.protocol !== "http:" || !isLoopbackHost(url.hostname) || url.href !== `${url.origin}/`) {
    throw new Error(`${setting} must be an HTTP loopback origin`);
  }
  return url.origin;
}

export function fixtureDatabaseUrl(value: string): URL {
  const url = URL.parse(value);
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) ||
      !isLoopbackHost(url.hostname) || !url.port || !url.username || !url.password ||
      url.pathname !== "/postgres" || url.search || url.hash) {
    throw new Error("SUPABASE_DB_URL must point to the loopback PostgreSQL database of a disposable Supabase stack");
  }
  return url;
}

export function resolveOnOrigin(origin: string, reference: string | URL, base: string | URL = origin): URL {
  const url = URL.parse(reference, base);
  if (url?.protocol !== "http:" || url.origin !== origin || url.username || url.password) {
    throw new Error("Integration request must stay on its configured HTTP origin");
  }
  return url;
}

export function createOriginFetch(origin: string, transport: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = resolveOnOrigin(origin, request ? request.url : String(input));
    return transport(request ?? url, { ...init, redirect: "manual" });
  };
}

export function betterAuthDatabaseUrl(value: string): URL {
  const url = fixtureDatabaseUrl(value);
  if (url.hostname !== "127.0.0.1" || url.username !== "bh_better_auth_app" || url.port === "54322") {
    throw new Error("Use the isolated Better Auth database role on the loopback preview");
  }
  return url;
}

export function pinnedFetch(origin: string, transport: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = resolveOnOrigin(origin, request ? request.url : String(input));
    return transport(request ?? url, { ...init, cache: "no-store", redirect: "error" });
  };
}
