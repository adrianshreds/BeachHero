export const USERNAME_PATTERN = "^[a-z][a-z0-9_]{2,29}$";
export const MAX_BIO_LENGTH = 280;
export const MAX_AVATAR_INPUT_BYTES = 10_000_000;
export const AVATAR_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const usernamePattern = new RegExp(USERNAME_PATTERN, "i");
const reserved = new Set([
  "admin", "administrator", "beachhero", "moderator", "mod", "support", "help", "official", "root", "system",
]);

export function parseUsername(value: unknown) {
  if (typeof value !== "string") return { error: "profileUsernameInvalid" } as const;
  const trimmed = value.trim();
  if (!usernamePattern.test(trimmed)) return { error: "profileUsernameInvalid" } as const;
  const username = trimmed.toLowerCase();
  if (reserved.has(username)) return { error: "profileUsernameReserved" } as const;
  return { username } as const;
}

export function validateBio(value: unknown) {
  if (typeof value !== "string" || value.length > MAX_BIO_LENGTH * 2 || value.includes("\0")) {
    return { error: "profileBioInvalid" } as const;
  }
  const bio = value.replace(/\r\n?/g, "\n").trim();
  if (Array.from(bio).length > MAX_BIO_LENGTH) return { error: "profileBioInvalid" } as const;
  return { bio: bio || null } as const;
}

export function isAvatarType(value: unknown): value is (typeof AVATAR_TYPES)[number] {
  return AVATAR_TYPES.some((type) => type === value);
}

export type AvatarError = "profileAvatarType" | "profileAvatarLarge" | "profileAvatarUnreadable"
  | "profileAvatarFailed" | "profileAvatarNeedsUsername";
