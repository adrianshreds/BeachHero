import { loadPublicGalleryContent } from "@/lib/media/delivery";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return new Response("Invalid media id", { status: 400 });
  }

  const result = await loadPublicGalleryContent(id);
  if (!result.ok) {
    return new Response(result.message, { status: result.status });
  }

  return new Response(result.bytes, {
    status: 200,
    headers: {
      "Content-Type": result.contentType,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
