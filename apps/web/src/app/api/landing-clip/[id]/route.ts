import { createClient } from "@supabase/supabase-js";
import { pinnedFetch } from "@/lib/loopback-policy";
import { authorizedMediaRangeResponse } from "@/lib/media/range-response";
import { isUuid } from "@/lib/media/rules";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "@/lib/supabase/env";
import { getPublishedMediaReader } from "@/lib/supabase/media-reader";

const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
const notFound = () => new Response(null, { status: 404, headers });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return notFound();

  // Always authorize as a guest, even when requested by the uploader or a moderator.
  // Both the public record and Storage visibility are checked on every range request.
  const origin = getPublicSupabaseUrl();
  const guest = createClient(origin, getPublicSupabaseKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pinnedFetch(origin) },
  });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(4_000)]);
  const [path, clip] = await Promise.all([
    guest.rpc("media_content_path", { p_media_id: id }).abortSignal(signal),
    guest.from("media").select("content_type").eq("id", id).eq("kind", "clip").eq("status", "published")
      .is("deleting_at", null).abortSignal(signal).maybeSingle(),
  ]);
  if (path.error || clip.error || typeof path.data !== "string" || !clip.data) return notFound();
  const reader = await getPublishedMediaReader();
  if (request.signal.aborted) return notFound();
  if (!reader) return new Response(null, { status: 503, headers });
  const storageSignal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]);
  const { data, error } = await reader.from("media").download(path.data, undefined, { signal: storageSignal });
  if (storageSignal.aborted || error || !data) return notFound();
  return authorizedMediaRangeResponse(request, await data.arrayBuffer(), clip.data.content_type);
}
