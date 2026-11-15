import { getBeachBySlug } from "@/data/beaches";
import { isValidCaptureLocalDate } from "@/lib/media/capture-date";

/**
 * Simple anonymous public search: beach + optional capture date ONLY.
 * No map, radius, time, photographer, matching or session inputs are read or
 * forwarded. Results render on the canonical beach gallery, which filters by
 * capture date before pagination with one deterministic order.
 */
export type PublicBeachSearchInput = { beach?: unknown; captureDate?: unknown };

export type PublicBeachSearchResult =
  | { kind: "redirect"; href: string }
  | {
      kind: "form";
      values: { beach: string; captureDate: string };
      errors: { beach?: string; captureDate?: string };
    };

export const BEACH_ERROR = "Choose a beach from the list.";
export const DATE_ERROR = "Choose one valid capture date (YYYY-MM-DD), or leave it empty.";

export function resolvePublicBeachSearch(input: PublicBeachSearchInput): PublicBeachSearchResult {
  const submitted = input.beach !== undefined || input.captureDate !== undefined;
  const rawBeach = typeof input.beach === "string" ? input.beach : "";
  const beach = rawBeach && getBeachBySlug(rawBeach) ? rawBeach : "";
  const dateOmitted = input.captureDate === undefined || input.captureDate === "";
  const captureDate = isValidCaptureLocalDate(input.captureDate) ? input.captureDate : "";

  if (!submitted) return { kind: "form", values: { beach: "", captureDate: "" }, errors: {} };

  const errors: { beach?: string; captureDate?: string } = {};
  if (!beach) errors.beach = BEACH_ERROR;
  if (!dateOmitted && !captureDate) errors.captureDate = DATE_ERROR;
  if (errors.beach || errors.captureDate) {
    return { kind: "form", values: { beach, captureDate }, errors };
  }

  const path = `/beaches/${encodeURIComponent(beach)}`;
  return { kind: "redirect", href: captureDate ? `${path}?captureDate=${captureDate}` : path };
}
