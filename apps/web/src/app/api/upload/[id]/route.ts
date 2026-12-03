import { identityOrigin } from "@/lib/better-auth/config";
import { currentAccount } from "@/lib/better-auth/viewer";
import { checkUpload, isUuid, MAX_UPLOAD_BYTES } from "@/lib/media/rules";
import { createClient } from "@/lib/supabase/server";

type Context = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: Context) {
  if (request.headers.get("origin") !== identityOrigin()) return new Response(null, { status: 403 });
  const { id } = await context.params;
  if (!isUuid(id)) return new Response(null, { status: 404 });
  const account = await currentAccount();
  if (!account) return new Response(null, { status: 401 });
  const type = request.headers.get("content-type") ?? "";
  const size = Number(request.headers.get("content-length"));
  const check = checkUpload({ type, size });
  if (!check.ok || !Number.isSafeInteger(size) || size <= 0 || !request.body) {
    return new Response(null, { status: 400 });
  }
  const supabase = await createClient();
  const { data: draft } = await supabase.from("media").select("storage_path, content_type")
    .eq("id", id).eq("owner_id", account.id).eq("status", "draft").is("deleting_at", null).maybeSingle();
  if (!draft || draft.content_type !== type) return new Response(null, { status: 404 });

  let received = 0;
  const stream = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > MAX_UPLOAD_BYTES || received > size) throw new Error("Upload exceeds declared size");
      controller.enqueue(chunk);
    },
    flush() {
      if (received !== size) throw new Error("Incomplete upload");
    },
  }));
  const { error } = await supabase.storage.from("media").upload(draft.storage_path, stream, {
    contentType: type, upsert: false, cacheControl: "0", duplex: "half",
  });
  if (error) return new Response(null, { status: /exist|duplicate/i.test(error.message) ? 409 : 502 });
  return new Response(null, { status: 204 });
}
