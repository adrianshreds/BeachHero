/**
 * HERO-81 shaka summary: pure types and parsing, safe for client components.
 * A shaka is recognition only. It is not identity, points or a ranking input.
 */
export type ShakaSummary = {
  count: number;
  viewerHasShaka: boolean;
  viewerIsOwner: boolean;
};

export type ShakaIntent = "give" | "withdraw";

export type ShakaActionState = {
  ok: boolean;
  message: string | null;
  /** Server-confirmed summary; null when the item is no longer public or the result is unknown. */
  summary: ShakaSummary | null;
};

export const SHAKA_SIGN_IN_MESSAGE = "Sign in to give a shaka.";
export const SHAKA_UNAVAILABLE_MESSAGE = "This media is no longer public, so shakas are closed.";
export const SHAKA_OWN_MEDIA_MESSAGE = "You can't give a shaka to your own media.";
export const SHAKA_FAILED_MESSAGE = "Your shaka could not be saved. Refresh to check the current state before trying again.";

export function parseShakaIntent(value: unknown): ShakaIntent | null {
  return value === "give" || value === "withdraw" ? value : null;
}

/** First row of a summary RPC result; null for zero rows (not public) or a malformed row. */
export function parseShakaSummary(data: unknown): ShakaSummary | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") return null;
  const { shaka_count, viewer_has_shaka, viewer_is_owner } = row as Record<string, unknown>;
  const count = typeof shaka_count === "string" ? Number(shaka_count) : shaka_count;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
  return {
    count,
    viewerHasShaka: viewer_has_shaka === true,
    viewerIsOwner: viewer_is_owner === true,
  };
}

export function shakaCountLabel(count: number): string {
  return count === 1 ? "1 shaka" : `${count} shakas`;
}

/** Map a give/withdraw RPC error to a person-facing message without echoing database text. */
export function shakaErrorMessage(message: string | undefined): string {
  const text = message ?? "";
  if (text.includes("authentication required")) return SHAKA_SIGN_IN_MESSAGE;
  if (text.includes("your own media")) return SHAKA_OWN_MEDIA_MESSAGE;
  if (text.includes("not available for shakas")) return SHAKA_UNAVAILABLE_MESSAGE;
  return SHAKA_FAILED_MESSAGE;
}
