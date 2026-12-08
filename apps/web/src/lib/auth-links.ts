import { safeNextPath } from "./media/rules";

export const AUTH_RETURN_COOKIE = "beachhero-auth-return";

export function authReturnPath(input: unknown): string {
  const path = safeNextPath(input);
  const { pathname } = new URL(path, "https://beachhero.invalid");
  if (pathname === "/" || pathname === "/login" || pathname.startsWith("/auth/") || pathname.startsWith("//")) {
    return "/upload";
  }
  return path;
}

// Read at runtime so a prebuilt ZIP can use its host's public origin.
export function appOrigin(): string {
  const configured = process.env.APP_ORIGIN;
  if (!configured) throw new Error("APP_ORIGIN is required for email-link sign-in");
  const url = new URL(configured);
  const localHttp = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((!localHttp && url.protocol !== "https:") || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("APP_ORIGIN must be the public HTTPS origin or a loopback development origin");
  }
  return url.origin;
}

// "link": the link is expired, used or invalid. "browser": it was opened somewhere other than the browser that asked for it.
// "busy": sign-in failed for a moment before the link was used, so the same button (or code) can be tried again.
export type LoginError = "link" | "browser" | "busy";

export function loginPath(next: string, error?: LoginError) {
  const params = new URLSearchParams({ next: authReturnPath(next) });
  if (error) params.set("error", error);
  return `/login?${params}`;
}
