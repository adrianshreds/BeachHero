import { loadPublicGalleryContent } from "@/lib/media/delivery";
import { authorizedMediaRangeResponse } from "@/lib/media/range-response";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return new Response("Invalid media id", {
      status: 400,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const result = await loadPublicGalleryContent(id);
  if (!result.ok) {
    return new Response(result.message, {
      status: result.status,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Range parsing/length disclosure happens only after per-request authorization.
  return authorizedMediaRangeResponse(request, result.bytes, result.contentType);
}
