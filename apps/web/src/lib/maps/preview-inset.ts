import type { Inset } from "./surf-style";

// The beach preview card floats over the landing map: on a desktop it takes a column on the right,
// on a phone it is a sheet along the bottom. These numbers match landing.css (.landing-preview).
export const PHONE_QUERY = "(max-width: 760px)";
const CARD_MARGIN = 16;
const CARD_GAP = 12;
const PHONE_SHEET = 372;

export function previewInset(mapWidth: number): Inset {
  if (typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches) return { right: 0, bottom: PHONE_SHEET };
  const card = Math.min(380, Math.max(280, mapWidth * 0.34));
  return { right: Math.round(card + CARD_MARGIN + CARD_GAP), bottom: 0 };
}
