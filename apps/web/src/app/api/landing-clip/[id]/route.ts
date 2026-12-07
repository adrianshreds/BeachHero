import { mediaNotFound, unreadyResponse } from "@/lib/media/delivery-response";
import { isUuid } from "@/lib/media/rules";
import { deliverObject } from "@/lib/media/stream-delivery";
import { mediaTransferLimiter } from "@/lib/media/transfer-limiter";
import { resolveDelivery } from "@/lib/db/media-delivery";
import { guestDb } from "@/lib/db/server";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return mediaNotFound(null);

  // Always authorize as a guest, even when requested by the uploader or a
  // moderator. Eligibility is checked again on every range request, and only
  // the validated public rendition is ever read.
  const delivery = await resolveDelivery(guestDb(), id, AbortSignal.any([request.signal, AbortSignal.timeout(4_000)]));
  // Only clips are landing clips: a photo in any state is simply not found.
  if (delivery.state !== "missing" && delivery.state !== "unavailable" && delivery.kind !== "clip") return mediaNotFound(null);
  if (delivery.state !== "ready") return unreadyResponse(delivery, false);
  if (delivery.audience !== "public") return mediaNotFound(null);
  return deliverObject(request, delivery.object, { limiter: mediaTransferLimiter() });
}
