import { ingressClient } from "@/lib/runtime-policy";
import { identityOrigin } from "@/lib/better-auth/config";
import { currentAccount } from "@/lib/better-auth/viewer";
import { checkUpload, isUuid, uploadByteLimit } from "@/lib/media/rules";
import { createClient, scopedAccountDb } from "@/lib/db/server";
import { putAndRegister } from "@/lib/db/objects";
import { mediaStore } from "@/lib/storage";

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
  const stored = await putAndRegister({
    store: mediaStore(), db: scopedAccountDb(account.id, { upload_path: draft.storage_path }), kind: "original",
    path: draft.storage_path, owner: account.id, contentType: type, body: stream,
    maxBytes: uploadByteLimit(check.kind), expectedSize: size, signal: request.signal,
  });
  if (!stored.ok) return new Response(null, { status: stored.reason === "exists" ? 409 : stored.reason === "refused" ? 403 : 502 });
  return new Response(null, { status: 204 });
}
