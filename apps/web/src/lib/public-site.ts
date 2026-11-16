/**
 * Set NEXT_PUBLIC_SITE_URL only to the operator-verified public production HTTPS
 * origin, before building. Leave it unset for development/preview deployments.
 * Syntax checks cannot verify domain ownership or production readiness. Never
 * infer this authority from request headers, hosting preview URLs, or Auth URLs.
 */
export function getPublicSiteOrigin(
  value: string | undefined = process.env.NEXT_PUBLIC_SITE_URL,
): string | null {
  // Accept an origin only, with an optional trailing slash. Reject raw paths
  // before URL parsing can normalize dot segments, backslashes or whitespace.
  if (!value || !/^https:\/\/[a-z0-9.-]+\/?$/i.test(value)) return null;

  try {
    const url = new URL(value);
    const labels = url.hostname.split(".");
    if (
      url.hostname.length > 253 ||
      labels.length < 2 ||
      labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      !/^[a-z]{2,63}$/.test(labels.at(-1) ?? "")
    ) return null;

    // No IP literals, local names, reserved examples, or obvious non-production
    // origins. All IP literals are excluded by the DNS-only checks above.
    const nonPublicLabels = new Set([
      "localhost", "local", "internal", "intranet", "lan", "home", "invalid",
      "test", "example", "dev", "development", "staging",
      "stage", "preview", "localhostlocaldomain",
    ]);
    if (labels.some((label) => nonPublicLabels.has(label))) return null;

    return url.origin;
  } catch {
    return null;
  }
}
