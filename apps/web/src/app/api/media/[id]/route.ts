import { authorizedMediaRangeResponse } from "@/lib/media/range-response";
import { isUuid } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

type RouteContext = { params: Promise<{ id: string }> };

const NO_STORE = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

function notFound() {
  return new Response("Not found", { status: 404, headers: NO_STORE });
}

// Streams photo/clip bytes with Range support. Authorization is re-checked on
// every request by Postgres (row + path) and again by Storage RLS on download,
// so a moderator hide takes effect on the very next request.
export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return new Response("Invalid media id", { status: 400, headers: NO_STORE });

  const supabase = await createClient();
  const [pathResult, rowResult] = await Promise.all([
    supabase.rpc("media_content_path", { p_media_id: id }),
    supabase.from("media").select("content_type").eq("id", id).maybeSingle(),
  ]);
  const path = pathResult.data as string | null;
  const contentType = rowResult.data?.content_type as string | undefined;
  if (pathResult.error || rowResult.error || !path || !contentType) return notFound();

  const { data: blob, error } = await supabase.storage.from("media").download(path);
  if (error || !blob) return notFound();

  return authorizedMediaRangeResponse(request, await blob.arrayBuffer(), contentType);
}
