import { loginPath } from "@/lib/auth-links";
import { currentAccount } from "@/lib/better-auth/viewer";
import { mediaNotFound, unreadyResponse } from "@/lib/media/delivery-response";
import { isPreviewSize, photoPreviews, renderPreview } from "@/lib/media/photo-preview";
import { isUuid, mediaTypeInfo } from "@/lib/media/rules";
import { deliverObject, readObjectBytes } from "@/lib/media/stream-delivery";
import { mediaTransferLimiter } from "@/lib/media/transfer-limiter";
import { resolveDelivery } from "@/lib/supabase/media-delivery";
import { createClient } from "@/lib/supabase/server";

type RouteContext = { params: Promise<{ id: string }> };

const NO_STORE = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

// The largest public photo rendition is 50 MiB; previews are decoded from it.
const MAX_PREVIEW_SOURCE_BYTES = 50 * 1024 * 1024;

// Serves a published capture's validated public rendition, or with ?preview= a
// small photo preview made from it. Every request (full, range, download and
// preview, cached or not) first asks Postgres whether this viewer may read the
// capture now, so a hide or deletion ends delivery on the next request. Bytes
// stream from Storage a range at a time; originals are never served here, except
// that a draft's owner and moderators may read the stored file of a draft or a
// hidden item.
export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return new Response("Invalid media id", { status: 400, headers: NO_STORE });
  const query = new URL(request.url).searchParams;
  const preview = query.get("preview");
  const download = query.get("download") === "1";
  if (preview !== null && !isPreviewSize(preview)) {
    return new Response("Invalid preview size", { status: 400, headers: NO_STORE });
  }
  if (download && preview) {
    return new Response("Choose either a preview or a download", { status: 400, headers: NO_STORE });
  }
  if (download && !await currentAccount()) {
    return new Response(null, { status: 303, headers: { ...NO_STORE, Location: loginPath(`/media/${id}`) } });
  }

  const supabase = await createClient();
  const delivery = await resolveDelivery(supabase, id, AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]));
  if (delivery.state !== "ready") return unreadyResponse(delivery);
  const { object } = delivery;
  const published = delivery.audience === "public";
  if (preview && (!published || !object.contentType.startsWith("image/"))) return mediaNotFound();
  const downloadType = download && mediaTypeInfo(object.contentType);
  if (download && (!published || !downloadType)) return mediaNotFound();

  const limiter = mediaTransferLimiter();
  if (preview) {
    // The key names the validated rendition and its revision, never an owner.
    const key = `${preview}:${delivery.key}:${delivery.revision}`;
    try {
      const bytes = await photoPreviews(key, async () => {
        const source = await readObjectBytes(object, {
          limiter, maxBytes: MAX_PREVIEW_SOURCE_BYTES, signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
        });
        if (!source.ok) throw Object.assign(new Error("Source unavailable"), { status: source.status });
        return renderPreview(source.bytes, preview, object.contentType);
      });
      if (!bytes) {
        return new Response("Preview busy", { status: 503, headers: { ...NO_STORE, "Retry-After": "2" } });
      }
      return new Response(new Uint8Array(bytes), {
        headers: { ...NO_STORE, "Content-Type": "image/webp", "Content-Length": String(bytes.length) },
      });
    } catch (error) {
      if ((error as { status?: number }).status === 503) {
        return new Response("Media busy", { status: 503, headers: { ...NO_STORE, "Retry-After": "1" } });
      }
      return new Response("Preview unavailable", { status: 422, headers: NO_STORE });
    }
  }

  return deliverObject(request, object, {
    limiter,
    headers: downloadType ? { "Content-Disposition": `attachment; filename="beachhero-${id}.${downloadType.ext}"` } : undefined,
  });
}
