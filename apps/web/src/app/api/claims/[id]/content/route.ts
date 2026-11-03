import { loadClaimReviewContent } from "@/lib/media/claim-delivery";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const result = await loadClaimReviewContent(id);
  const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
  if (!result.ok) return new Response(result.message, { status: result.status, headers });
  return new Response(result.bytes, { headers: { ...headers, "Content-Type": result.contentType } });
}
