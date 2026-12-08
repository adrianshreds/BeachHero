import type { Inset } from "./surf-style";

// What the home page draws over its map. On a desktop the right column (question card or result bar,
// then the location cards or the preview text card) takes a column on the right; on a phone those cards
// sit below the map and only the question card or result bar sits on it, along the top. The bottom
// 40 px stay free for Google's logo and attribution. These numbers match landing.css (.landing-top,
// .landing-side).
export const PHONE_QUERY = "(max-width: 760px)";
const CARD_MARGIN = 16;
const CARD_GAP = 12;
export const ATTRIBUTION_BAND = 40;

// Google's zoom buttons (controlSize 44, bottom right, just above the attribution): no beach label, dot or
// player goes under them, and the home map's camera keeps the beaches this far from the right edge.
export const ZOOM_KEEP_OUT = { w: 64, h: 112 };
// The camera keeps every beach point this far from the right edge, so a dot (9 px) clears the buttons too.
export const ZOOM_SIDE_PADDING = ZOOM_KEEP_OUT.w + 12;
export const zoomBox = (size: { w: number; h: number }) =>
  ({ left: size.w - ZOOM_KEEP_OUT.w, top: size.h - ATTRIBUTION_BAND - ZOOM_KEEP_OUT.h, right: size.w, bottom: size.h });

export const columnWidth = (mapWidth: number) => Math.round(Math.min(360, Math.max(280, mapWidth * 0.34)));

// `top` is the height of what sits along the top of the map on a phone (0 when nothing does).
export function homeInset(mapWidth: number, top: number): Inset {
  if (typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches) {
    return { right: 0, bottom: ATTRIBUTION_BAND, top: top > 0 ? top + CARD_GAP : 0 };
  }
  return { right: columnWidth(mapWidth) + CARD_MARGIN + CARD_GAP, bottom: ATTRIBUTION_BAND, top: 0 };
}
