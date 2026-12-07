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

function normalizeBio(value: string) {
  return value.replace(/\r\n?/g, "\n").trim();
}

export function countBioCharacters(value: string) {
  return Array.from(normalizeBio(value)).length;
}

export function validateBio(value: unknown) {
  if (typeof value !== "string" || value.includes("\0") || countBioCharacters(value) > MAX_BIO_LENGTH) return { error: "profileBioInvalid" } as const;
  return { bio: normalizeBio(value) || null } as const;
}

export function isAvatarType(value: unknown): value is (typeof AVATAR_TYPES)[number] {
  return AVATAR_TYPES.some((type) => type === value);
}

export type AvatarError = "profileAvatarType" | "profileAvatarLarge" | "profileAvatarUnreadable"
  | "profileAvatarFailed" | "profileAvatarNeedsUsername" | "profileAvatarResolution";
