import { getBeachBySlug } from "@/data/beaches";
import { isValidCaptureLocalDate } from "@/lib/media/capture-date";

/**
 * Simple MVP destination for a live Studio drop invite: the public gallery
 * for the invite's beach, filtered to the drop's capture date when it is a
 * valid date. Find-footage matching is deferred, so invites never enter it.
 *
 * Only beaches in the public directory get a beach link; anything else falls
 * back to the directory. The slug is taken from the directory entry, never
 * echoed raw, so the path cannot be steered off /beaches.
 */
export function inviteDiscoveryPath(invite: {
  beachSlug: string;
  prefillLocalDate: string | null;
}): string {
  const beach = getBeachBySlug(invite.beachSlug);
  if (!beach) return "/beaches";
  const path = `/beaches/${encodeURIComponent(beach.slug)}`;
  if (!isValidCaptureLocalDate(invite.prefillLocalDate)) return path;
  return `${path}?captureDate=${invite.prefillLocalDate}`;
}
