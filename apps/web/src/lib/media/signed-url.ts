import "server-only";

/**
 * @deprecated HERO-15 review: do not mint reusable Storage signed URLs for
 * gallery or footage delivery. Use `delivery.ts` proxy loaders instead.
 */
export async function mintAuthorizedMediaUrl(
  _mediaId: string,
): Promise<{ ok: false; message: string }> {
  return {
    ok: false,
    message:
      "Direct Storage signed URLs are disabled. Use the per-request media content proxy.",
  };
}
