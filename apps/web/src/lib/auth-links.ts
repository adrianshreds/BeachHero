import { safeNextPath } from "./media/rules.ts";

export const AUTH_RETURN_COOKIE = "beachhero-auth-return";
/** The longest destination a sign-in keeps; a longer one falls back to the default like any refused value. */
export const MAX_RETURN_PATH_LENGTH = 4096;

/**
 * The one rule for where a sign-in leads: the sign-in page, the request (and its return cookie), the code row the
 * destination is sealed into and the redemption all pass it through here, so a destination that is accepted once
 * is accepted, and kept whole, at every step.
 */
export function authReturnPath(input: unknown): string {
  if (typeof input === "string" && input.length > MAX_RETURN_PATH_LENGTH) return "/upload";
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
