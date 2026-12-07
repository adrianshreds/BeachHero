import { ingressClient } from "@/lib/runtime-policy";
import { identityOrigin } from "@/lib/better-auth/config";
import { currentAccount } from "@/lib/better-auth/viewer";
import { checkUpload, isUuid, uploadByteLimit } from "@/lib/media/rules";
import { createClient, scopedAccountDb } from "@/lib/db/server";
import { pacePolicy, startPace } from "@/lib/media/upload-pace";
import { uploadSlotPool, withUploadSlot } from "@/lib/media/upload-slot";
import { putAndRegister } from "@/lib/db/objects";
import { mediaRoom, mediaStore } from "@/lib/storage";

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
  const db = await createClient();
  const { data: draft } = await db.rpc("own_media_upload", { p_media_id: id })
    .maybeSingle<{ storage_path: string; content_type: string; status: string; deleting_at: string | null }>();
  if (!draft || draft.status !== "draft" || draft.deleting_at !== null || draft.content_type !== type) {
    return new Response(null, { status: 404 });
  }

  // Everything below runs before one byte of the body is read: a draft that already has its file, one
  // that would break a limit, a full disk or a busy server answers at once.
  const receive = async () => {
    const { data: admission, error } = await db.rpc("upload_admission", { p_media_id: id, p_size: size });
    if (error) return new Response(null, { status: 502 });
    if (admission === "exists") return new Response(null, { status: 409 });
    // A new account's first capture failed to publish and still counts: the page says what to do.
    if (admission === "unproven_bytes") return new Response(null, { status: 507, headers: { "x-beachhero-reason": "first-capture" } });
    if (admission === "draft_bytes" || admission === "account_bytes") return new Response(null, { status: 507 });
    if (admission !== "ok") return new Response(null, { status: 404 });
    if (!(await mediaRoom(size)).ok) return new Response(null, { status: 507, headers: { "retry-after": "900" } });

    // The upload keeps its slot only while it makes progress (see lib/media/upload-pace.ts).
    const pace = startPace(size, pacePolicy());
    let received = 0;
    const stream = request.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        pace.count(chunk.byteLength);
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
      maxBytes: uploadByteLimit(check.kind), expectedSize: size, signal: AbortSignal.any([request.signal, pace.signal]),
    }).finally(pace.stop);
    if (stored.ok) return new Response(null, { status: 204 });
    if (pace.reason()) return new Response(null, { status: 408, headers: { connection: "close" } });
    return new Response(null, { status: stored.reason === "exists" ? 409 : stored.reason === "quota" ? 507 : stored.reason === "refused" ? 403 : 502 });
  };

  // A failure inside the upload itself is not "the server is busy": it is rethrown (the framework
  // answers 500). Only a failure to get a lease at all is answered 503.
  let uploadFailure: { error: unknown } | undefined;
  const slot = await withUploadSlot(uploadSlotPool(), account.id, id, async () => {
    try {
      return await receive();
    } catch (error) {
      uploadFailure = { error };
      throw error;
    }
  }).catch((error) => {
    if (uploadFailure && uploadFailure.error === error) throw error;
    return null;
  });
  // No lease could be had at all (the small lease pool is exhausted or the database is away).
  if (!slot) return new Response(null, { status: 503, headers: { "retry-after": "30" } });
  if (!slot.ok) return new Response(null, { status: 429, headers: { "retry-after": "30" } });
  return slot.value;
}
