import { loginPath } from "@/lib/auth-links";
import { currentAccount } from "@/lib/better-auth/viewer";
import { isPreviewSize, photoPreviews, renderPreview } from "@/lib/media/photo-preview";
import { authorizedMediaRangeResponse } from "@/lib/media/range-response";
import { isUuid, mediaTypeInfo } from "@/lib/media/rules";
import { getPublishedMediaReader } from "@/lib/supabase/media-reader";
import { createClient } from "@/lib/supabase/server";

type RouteContext = { params: Promise<{ id: string }> };

const NO_STORE = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

function notFound() {
  return new Response("Not found", { status: 404, headers: NO_STORE });
}

// Serves photo/clip bytes with Range support, or with ?preview= a small published-photo
// rendition. Each app request resolves a currently readable path in Postgres before any
// bytes are downloaded from Storage or taken from the preview cache.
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
  const [pathResult, rowResult] = await Promise.all([
    supabase.rpc("media_content_path", { p_media_id: id }),
    supabase.from("media").select("content_type, status, published_at").eq("id", id).maybeSingle(),
  ]);
  const path = pathResult.data as string | null;
  const contentType = rowResult.data?.content_type as string | undefined;
  if (pathResult.error || rowResult.error || !path || !contentType) return notFound();
  // Drafts and hidden items stay readable to some viewers through the inline route.
  const published = rowResult.data?.status === "published";
  if (preview && (!published || !contentType.startsWith("image/"))) return notFound();
  const downloadType = download && mediaTypeInfo(contentType);
  if (download && (!published || !downloadType)) return notFound();

  // Authorize with the visitor's own session before using the server-only,
  // published-media reader. Private previews still use the caller's session.
  const reader = published ? await getPublishedMediaReader() : supabase.storage;
  if (!reader) return new Response("Media temporarily unavailable", { status: 503, headers: NO_STORE });

  if (preview) {
    // The publication time changes if an id and path are ever deleted and used again.
    const key = `${preview}:${path}:${rowResult.data?.published_at}`;
    try {
      const bytes = await photoPreviews(key, async () => {
        const original = await reader.from("media").download(path, undefined, { signal: AbortSignal.timeout(20_000) });
        if (original.error || !original.data) throw new Error("Original unavailable");
        return renderPreview(new Uint8Array(await original.data.arrayBuffer()), preview, contentType);
      });
      if (!bytes) {
        return new Response("Preview busy", { status: 503, headers: { ...NO_STORE, "Retry-After": "2" } });
      }
      return new Response(new Uint8Array(bytes), {
        headers: { ...NO_STORE, "Content-Type": "image/webp", "Content-Length": String(bytes.length) },
      });
    } catch {
      return new Response("Preview unavailable", { status: 422, headers: NO_STORE });
    }
  }

  const { data: blob, error } = await reader.from("media").download(path);
  if (error || !blob) return notFound();

  const response = authorizedMediaRangeResponse(request, await blob.arrayBuffer(), contentType);
  if (downloadType) {
    response.headers.set("Content-Disposition", `attachment; filename="beachhero-${id}.${downloadType.ext}"`);
  }
  return response;
}
