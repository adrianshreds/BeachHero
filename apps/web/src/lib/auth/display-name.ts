export type DisplayNameResult =
  | { ok: true; value: string }
  | { ok: false; message: string };

export function normalizeDisplayName(
  raw: string,
  email?: string | null,
): DisplayNameResult {
  const value = raw.trim().replace(/\s+/g, " ");
  if (value.length < 2) {
    return {
      ok: false,
      message: "Choose a public display name (at least 2 characters).",
    };
  }
  if (value.length > 40) {
    return { ok: false, message: "Display names can be at most 40 characters." };
  }
  if (value.includes("@")) {
    return { ok: false, message: "Display names cannot be email addresses." };
  }

  const emailLocal = email?.includes("@")
    ? email.split("@")[0]?.toLowerCase()
    : null;
  if (emailLocal && value.toLowerCase() === emailLocal) {
    return {
      ok: false,
      message: "Pick a public name that is not your email username.",
    };
  }

  return { ok: true, value };
}
