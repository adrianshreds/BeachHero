export type DropMediaLockSignal = {
  visibility: string | null;
  moderation_status: string | null;
  status: string | null;
};

/**
 * Capture provenance becomes immutable once any linked media is under public
 * review or has been moderation-approved / published.
 */
export function isSurfDropCaptureLocked(
  media: DropMediaLockSignal[] | null | undefined,
): boolean {
  if (!media || media.length === 0) return false;
  return media.some((item) => {
    if (item.moderation_status === "approved") return true;
    if (item.visibility === "public") return true;
    return false;
  });
}
