import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

const GALLERY_SIGNED_URL_TTL_SECONDS = 120;

/**
 * Mint a short-lived signed URL for an approved public gallery object.
 * media-public is a private bucket gated by Storage RLS; do not use /object/public/.
 */
export async function mintPublicGallerySignedUrl(
  storageBucket: string,
  storagePath: string,
): Promise<string | null> {
  if (storageBucket !== "media-public" || !storagePath) return null;

  try {
    const admin = createAdminClient();
    const signed = await admin.storage
      .from(storageBucket)
      .createSignedUrl(storagePath, GALLERY_SIGNED_URL_TTL_SECONDS);
    if (signed.error || !signed.data?.signedUrl) return null;
    return signed.data.signedUrl;
  } catch {
    return null;
  }
}

export { GALLERY_SIGNED_URL_TTL_SECONDS };
