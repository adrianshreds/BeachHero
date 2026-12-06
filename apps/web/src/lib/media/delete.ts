// Owner deletion of one media item, in three retryable steps:
//   1. begin_media_deletion: the row is marked and leaves every view at once.
//   2. Storage API remove: the bytes go (supported API, never a table delete).
//   3. finish_media_deletion: the row goes, but only once the database itself
//      confirms the stored file is gone. It refuses while the bytes remain.
// Any failure leaves the item marked for deletion and invisible to others;
// running the flow again picks up where it stopped. Success is reported only
// after step 3 says the row is gone.

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

export type DeleteClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
  storage: {
    from(bucket: string): {
      remove(paths: string[]): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    };
  };
};

export type DeleteOutcome =
  | { ok: true; result: "deleted" | "already_deleted" }
  | { ok: false; stage: "begin" | "storage" | "finish"; error: "deleteRefused" | "deleteFailed" | typeof DELETE_RETRY };

export const DELETE_RETRY = "deleteRetry";

export async function deleteMediaFlow(client: DeleteClient, mediaId: string): Promise<DeleteOutcome> {
  const begin = await client.rpc("begin_media_deletion", { p_media_id: mediaId });
  if (begin.error) {
    if (begin.error.code === "P0002") {
      // Either not ours, or a previous attempt already finished.
      const again = await client.rpc("finish_media_deletion", { p_media_id: mediaId });
      if (!again.error && again.data === "already_deleted") return { ok: true, result: "already_deleted" };
      return { ok: false, stage: "begin", error: "deleteRefused" };
    }
    return { ok: false, stage: "begin", error: "deleteFailed" };
  }
  const path = typeof begin.data === "string" ? begin.data : "";
  if (!path) return { ok: false, stage: "begin", error: DELETE_RETRY };

  const rendition = await client.rpc("media_rendition_for_deletion", { p_media_id: mediaId });
  if (rendition.error) return { ok: false, stage: "storage", error: DELETE_RETRY };
  const paths = typeof rendition.data === "string" ? [path, rendition.data] : [path];
  const removed = await client.storage.from("media").remove(paths);
  if (removed.error) return { ok: false, stage: "storage", error: DELETE_RETRY };

  const finish = await client.rpc("finish_media_deletion", { p_media_id: mediaId });
  if (finish.error) return { ok: false, stage: "finish", error: DELETE_RETRY };
  if (finish.data === "deleted" || finish.data === "already_deleted") {
    return { ok: true, result: finish.data };
  }
  return { ok: false, stage: "finish", error: DELETE_RETRY };
}
