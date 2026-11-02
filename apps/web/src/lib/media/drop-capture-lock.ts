export type DropMediaLockSignal = {
  visibility: string | null;
  moderation_status: string | null;
  status: string | null;
};

/**
 * Capture provenance becomes immutable once any linked media is under public
 * review or has been moderation-approved / published, or the drop already has
 * a sticky capture_locked_at from a prior public-review submission.
 */
export function isSurfDropCaptureLocked(
  media: DropMediaLockSignal[] | null | undefined,
  options?: { captureLockedAt?: string | null },
): boolean {
  if (options?.captureLockedAt) return true;
  if (!media || media.length === 0) return false;
  return media.some((item) => {
    if (item.moderation_status === "approved") return true;
    if (item.visibility === "public") return true;
    return false;
  });
}
