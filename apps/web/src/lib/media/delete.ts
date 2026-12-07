// Owner deletion of one media item, in retryable steps:
//   1. begin_media_deletion: the row is marked and leaves every view at once.
//   2. media_files_for_deletion lists the stored files (original and public copy). Each one is
//      removed from disk, then confirm_media_file_removed drops its registry row.
//   3. finish_media_deletion: the item's row goes, but only once no file row remains.
// Any failure leaves the item marked for deletion and invisible to others; running the flow
// again picks up where it stopped (both removals are idempotent). Success is reported only
// after step 3 says the row is gone. Copies in the host's backups expire with the backup
// retention and are described on the privacy page (src/app/privacy).
import { isUuid } from "./rules.ts";
import type { ObjectKind, ObjectStore } from "../storage/object-store.ts";

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

export type DeleteClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
  store: Pick<ObjectStore, "remove">;
};

export type DeleteOutcome =
  | { ok: true; result: "deleted" | "already_deleted" }
  | { ok: false; stage: "begin" | "storage" | "finish"; error: "deleteRefused" | "deleteFailed" | typeof DELETE_RETRY };

export const DELETE_RETRY = "deleteRetry";

/** Rows of { kind, object_id } from a files_for_ function, or null when anything about them is unexpected. */
export function storedFiles(data: unknown): { kind: ObjectKind; id: string }[] | null {
  if (!Array.isArray(data)) return null;
  const files: { kind: ObjectKind; id: string }[] = [];
  for (const row of data as { kind?: unknown; object_id?: unknown }[]) {
    if ((row?.kind !== "original" && row?.kind !== "rendition") || !isUuid(row.object_id)) return null;
    files.push({ kind: row.kind, id: row.object_id });
  }
  return files;
}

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

  const listed = await client.rpc("media_files_for_deletion", { p_media_id: mediaId });
  const files = listed.error ? null : storedFiles(listed.data);
  if (!files) return { ok: false, stage: "storage", error: DELETE_RETRY };
  for (const { kind, id } of files) {
    try {
      await client.store.remove(kind, id);
    } catch {
      return { ok: false, stage: "storage", error: DELETE_RETRY };
    }
    const confirmed = await client.rpc("confirm_media_file_removed", { p_media_id: mediaId, p_object_id: id });
    if (confirmed.error || (confirmed.data !== "removed" && confirmed.data !== "absent")) {
      return { ok: false, stage: "storage", error: DELETE_RETRY };
    }
  }

  const finish = await client.rpc("finish_media_deletion", { p_media_id: mediaId });
  if (finish.error) return { ok: false, stage: "finish", error: DELETE_RETRY };
  if (finish.data === "deleted" || finish.data === "already_deleted") {
    return { ok: true, result: finish.data };
  }
  return { ok: false, stage: "finish", error: DELETE_RETRY };
}
