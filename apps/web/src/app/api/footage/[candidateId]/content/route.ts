import { loadFootagePreviewContent } from "@/lib/media/delivery";

type RouteContext = { params: Promise<{ candidateId: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { candidateId } = await context.params;
  if (!candidateId || !/^[0-9a-f-]{36}$/i.test(candidateId)) {
    return new Response("Invalid candidate id", { status: 400 });
  }

  const result = await loadFootagePreviewContent(candidateId);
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
