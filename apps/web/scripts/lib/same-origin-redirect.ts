/**
 * Same-origin redirect validation for HTTP integration harnesses that forward
 * cookies across redirect hops.
 *
 * A harness must never forward auth/invite cookies to a Location it has not
 * validated. This helper resolves a Location header against the trusted base,
 * rejects anything that is not the same scheme + port (+ loopback-equivalent
 * host), and returns a URL rebuilt on the trusted base origin so the follow-up
 * request can only ever target the base server.
 */

const LOOPBACK_ALIASES = new Set(["127.0.0.1", "localhost"]);

export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.has(status);
}

export class UnsafeRedirectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeRedirectError";
  }
}

function sameHost(expected: URL, actual: URL): boolean {
  if (expected.hostname === actual.hostname) return true;
  // Next.js may normalize 127.0.0.1 <-> localhost in Location headers.
  return LOOPBACK_ALIASES.has(expected.hostname) && LOOPBACK_ALIASES.has(actual.hostname);
}

/**
 * Validate `location` against `base` BEFORE any cookie is attached.
 * Returns a URL on the exact base origin (path, search preserved; hash dropped).
 * Throws UnsafeRedirectError for missing, cross-origin (including
 * protocol-relative "//other-host" and backslash forms), alternate-port,
 * scheme-changing, or credential-bearing redirects. A protocol-relative
 * Location that resolves to the trusted origin (e.g. "//127.0.0.1:3000/x", or
 * its localhost alias) is accepted and reconstructed on the trusted origin.
 */
export function resolveSameOriginRedirect(location: string | null | undefined, base: string): URL {
  const trusted = new URL(base);
  if (location === null || location === undefined || location.trim() === "") {
    throw new UnsafeRedirectError("redirect is missing a Location header");
  }
  let resolved: URL;
  try {
    resolved = new URL(location, trusted);
  } catch {
    throw new UnsafeRedirectError(`redirect Location is not a valid URL: ${JSON.stringify(location)}`);
  }
  if (resolved.username !== "" || resolved.password !== "") {
    throw new UnsafeRedirectError("redirect Location must not carry credentials");
  }
  if (resolved.protocol !== trusted.protocol) {
    throw new UnsafeRedirectError(`redirect changed scheme to ${resolved.protocol}`);
  }
  if (resolved.port !== trusted.port) {
    throw new UnsafeRedirectError(`redirect changed port to ${resolved.port || "(default)"}`);
  }
  if (!sameHost(trusted, resolved)) {
    throw new UnsafeRedirectError(`redirect left trusted host: ${resolved.hostname}`);
  }
  // Rebuild on the trusted origin so the literal Location host is never contacted.
  // Assign components instead of re-parsing a string: a path such as
  // "//evil.example/x" must never be re-read as a protocol-relative URL.
  const safe = new URL(trusted.origin);
  safe.pathname = resolved.pathname;
  safe.search = resolved.search;
  return safe;
}
