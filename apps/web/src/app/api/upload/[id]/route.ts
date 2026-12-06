import { createClient as createStorageClient } from "@supabase/supabase-js";
import { ingressClient } from "@/lib/runtime-policy";
import { identityOrigin } from "@/lib/better-auth/config";
import { photographerGatewayToken } from "@/lib/better-auth/tokens";
import { supabaseFetch } from "@/lib/supabase/fetch";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "@/lib/supabase/env";
import { currentAccount } from "@/lib/better-auth/viewer";
import { checkUpload, isUuid, uploadByteLimit } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: Context) {
  if (!ingressClient(request.headers) || request.headers.get("origin") !== identityOrigin()) return new Response(null, { status: 403 });
  const { id } = await context.params;
  if (!isUuid(id)) return new Response(null, { status: 404 });
  const account = await currentAccount();
  if (!account) return new Response(null, { status: 401 });
  const type = request.headers.get("content-type") ?? "";
  const size = Number(request.headers.get("content-length"));
  const check = checkUpload({ type, size });
  if (!check.ok && (check.message === "uploadClipSize" || check.message === "uploadPhotoSize")) {
    return new Response(null, { status: 413 });
  }
  if (!check.ok || !request.body) {
    return new Response(null, { status: 400 });
  }
  const supabase = await createClient();
  const { data: draft } = await supabase.rpc("own_media_upload", { p_media_id: id })
    .maybeSingle<{ storage_path: string; content_type: string; status: string; deleting_at: string | null }>();
  if (!draft || draft.status !== "draft" || draft.deleting_at !== null || draft.content_type !== type) {
    return new Response(null, { status: 404 });
  }

  let received = 0;
  const stream = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > uploadByteLimit(check.kind) || received > size) throw new Error("Upload exceeds declared size");
      controller.enqueue(chunk);
    },
    flush() {
      if (received !== size) throw new Error("Incomplete upload");
    },
  }));
  const token = await photographerGatewayToken(account.id, { upload_path: draft.storage_path });
  const origin = getPublicSupabaseUrl();
  const fetcher = supabaseFetch(origin);
  const storage = createStorageClient(origin, getPublicSupabaseKey(), {
    accessToken: async () => token,
    global: { fetch: (input, init) => fetcher(input, { ...init, signal: request.signal }) },
  }).storage;
  const { error } = await storage.from("media").upload(draft.storage_path, stream, {
    contentType: type, upsert: false, cacheControl: "0", duplex: "half", headers: { "Content-Length": String(size) },
  });
  if (error) return new Response(null, { status: /exist|duplicate/i.test(error.message) ? 409 : 502 });
  return new Response(null, { status: 204 });
}
