// What the operator may learn when a sign-in link is refused: why (a fixed list) and a coarse browser family
// (a fixed list). Never the token, the email, the IP address or the full user-agent text, so the log line is
// safe to keep and cannot be steered by whoever sends the request.
export type LinkRefusal = "bad-token" | "no-cookie" | "bad-browser-proof" | "bad-settings-proof" | "bad-intent" | "not-accepted";
export type UserAgentFamily = "ios-inapp" | "ios-safari" | "ios-chrome" | "android-webview" | "chrome" | "edge" | "firefox" | "safari" | "other" | "none";

/**
 * A short family for the user-agent header. iOS Mail opens links in a web view whose user agent has no
 * "Safari/" token, as do other iOS in-app browsers; they cannot be told apart, so they share "ios-inapp".
 */
export function userAgentFamily(header: string | null | undefined): UserAgentFamily {
  const ua = (header ?? "").slice(0, 400);
  if (!ua) return "none";
  if (/\b(?:Edg|EdgA|EdgiOS)\//.test(ua)) return "edge";
  if (/\b(?:FxiOS|Firefox)\//.test(ua)) return "firefox";
  const ios = /\b(?:iPhone|iPad|iPod)\b/.test(ua);
  if (ios) {
    if (/\bCriOS\//.test(ua)) return "ios-chrome";
    return /\bSafari\//.test(ua) ? "ios-safari" : "ios-inapp";
  }
  if (/\bAndroid\b/.test(ua) && /; wv\)/.test(ua)) return "android-webview";
  if (/\bChrome\//.test(ua)) return "chrome";
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return "safari";
  return "other";
}

export function linkRefusalLine(reason: LinkRefusal, userAgent: string | null | undefined) {
  return `[auth] sign-in link refused: ${reason} ua=${userAgentFamily(userAgent)}`;
}

/** The login page shows "open it in the same browser" for these, and "expired or invalid" for the rest. */
export function refusalError(reason: LinkRefusal): "browser" | "link" {
  return reason === "no-cookie" || reason === "bad-browser-proof" ? "browser" : "link";
}
