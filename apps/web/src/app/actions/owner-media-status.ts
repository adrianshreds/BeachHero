"use server";

import {
  isMediaUuid,
  readOwnerMediaStatus,
  type OwnerMediaStatusResult,
} from "@/lib/media/owner-media-status";
import { createClient } from "@/lib/supabase/server";

/**
 * Read-only owner status for one saved media UUID (HERO-45 reconciliation
 * foundation). Never redirects or throws; never finalizes, publishes or
 * withdraws. A `confirmed` result is non-atomic (separate reads, possibly
 * different moments) and never proves a finalize or publication completed.
 * See `OwnerMediaStatusResult` in `@/lib/media/owner-media-status`.
 */
export async function getOwnerMediaStatusAction(
  mediaId: string,
): Promise<OwnerMediaStatusResult> {
  if (!isMediaUuid(mediaId)) return { kind: "invalid_id" };
  try {
    const supabase = await createClient();
    return await readOwnerMediaStatus(supabase, mediaId);
  } catch {
    return { kind: "unknown", stage: "auth" };
  }
}
