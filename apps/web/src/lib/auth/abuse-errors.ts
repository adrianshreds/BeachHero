/**
 * Stable database error markers for HERO-19 abuse / adult gates.
 * UI surfaces short neutral copy; do not invent alternate codes client-side.
 */

export const BH_RATE_LIMIT_PREFIX = "BH_RATE_LIMIT:";
export const BH_ADULT_REQUIRED_PREFIX = "BH_ADULT_REQUIRED:";

export function mapAbuseOrAdultError(
  message: string | null | undefined,
  fallback: string,
): string {
  const text = message ?? "";
  if (text.includes(`${BH_RATE_LIMIT_PREFIX}media_upload_reservations`)) {
    return "Upload limit reached. Try again in about an hour.";
  }
  if (text.includes(`${BH_RATE_LIMIT_PREFIX}moderation_reports`)) {
    return "Report limit reached. Try again tomorrow.";
  }
  if (text.includes(`${BH_RATE_LIMIT_PREFIX}footage_search_requests`)) {
    return "Search limit reached. Try again tomorrow.";
  }
  if (text.includes(`${BH_ADULT_REQUIRED_PREFIX}pilot_18_plus`)) {
    return "The BeachHero pilot is for adults 18+. Confirm your age in onboarding to continue.";
  }
  if (text.includes(BH_ADULT_REQUIRED_PREFIX)) {
    return "The BeachHero pilot is for adults 18+. Confirm your age in onboarding to continue.";
  }
  return fallback;
}
