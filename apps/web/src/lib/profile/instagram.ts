// An Instagram handle is stored and shown only in this validated form, and a link is
// built only from it: no pasted web address, no lookup, no embed. The database
// applies the same format (clean_instagram_handle) and is the authority.
export const INSTAGRAM_HANDLE_PATTERN = "^[a-z0-9_]([a-z0-9._]{0,28}[a-z0-9_])?$";
export const MAX_INSTAGRAM_LENGTH = 30;

const pattern = new RegExp(INSTAGRAM_HANDLE_PATTERN);
// Instagram's own pages, which a handle must not point at.
const instagramPages = new Set([
  "p", "reel", "reels", "explore", "accounts", "stories", "direct", "tv", "about", "legal", "developer",
  "directory", "web", "oauth", "challenge", "api", "press", "privacy", "terms", "instagram",
]);

function valid(handle: string) {
  return pattern.test(handle) && !handle.includes("..") && !instagramPages.has(handle);
}

// Empty means "no handle". One leading @ is allowed; anything else that is not a bare handle is refused.
export function parseInstagramHandle(value: unknown) {
  if (value === null || value === undefined) return { handle: null } as const;
  if (typeof value !== "string") return { error: "profileInstagramInvalid" } as const;
  let handle = value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "").toLowerCase();
  if (!handle) return { handle: null } as const;
  if (handle.startsWith("@")) handle = handle.slice(1);
  return valid(handle) ? { handle } as const : { error: "profileInstagramInvalid" } as const;
}

// Null for anything that is not an already-clean handle, so a bad stored value can never become a link.
export function instagramProfileUrl(handle: unknown) {
  return typeof handle === "string" && valid(handle) ? `https://www.instagram.com/${handle}/` : null;
}
