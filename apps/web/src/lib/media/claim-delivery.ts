import "server-only";

import type { MediaDelivery } from "@/lib/media/delivery";

/** Retired review access is never an authorization for private media. */
export async function loadClaimReviewContent(claimId: string): Promise<MediaDelivery> {
  void claimId;
  return { ok: false, status: 410, message: "Identity claims have been retired." };
}
