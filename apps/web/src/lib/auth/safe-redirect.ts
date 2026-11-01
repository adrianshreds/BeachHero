/**
 * Allow only same-origin relative application paths for post-auth redirects.
 * Rejects protocol-relative, absolute, backslash, and userinfo (@) tricks.
 */
export function safeRedirectPath(
  candidate: string | null | undefined,
  origin?: string,
): string | null {
  if (!candidate) {
    return null;
  }

  const raw = candidate.trim();
  if (!raw.startsWith("/")) {
    return null;
  }
  if (raw.startsWith("//") || raw.startsWith("/\\")) {
    return null;
  }
  if (raw.includes("\\") || raw.includes("@")) {
    return null;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    return null;
  }

  // Disallow encoded tricks that decode to protocol-relative or external hosts.
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (
    decoded.startsWith("//") ||
    decoded.includes("\\") ||
    decoded.includes("@") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)
  ) {
    return null;
  }

  const base = origin ?? "http://127.0.0.1";
  let resolved: URL;
  try {
    resolved = new URL(raw, base);
  } catch {
    return null;
  }

  const expectedOrigin = new URL(base).origin;
  if (resolved.origin !== expectedOrigin) {
    return null;
  }
  if (!resolved.pathname.startsWith("/")) {
    return null;
  }

  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export function appendSafeNext(path: string, next: string | null): string {
  if (!next) {
    return path;
  }
  const url = new URL(path, "http://beachhero.local");
  url.searchParams.set("next", next);
  return `${url.pathname}${url.search}`;
}
