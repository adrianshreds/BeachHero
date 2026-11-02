import "server-only";

/**
 * @deprecated HERO-15 review: public gallery uses `/api/media/[id]/content`
 * with per-request eligibility checks. Do not mint Storage signed URLs.
 */
export async function mintPublicGallerySignedUrl(
  _storageBucket: string,
  _storagePath: string,
): Promise<string | null> {
  return null;
}
