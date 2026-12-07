// Moderator hide of one media item, in retryable steps:
//   1. hide_media: the item leaves every policy-checked view at once. Every NEW request for its
//      bytes is refused from this moment, because each request is authorized afresh.
//   2. The files move to quarantine (out of the live tree). This is housekeeping that also
//      stops any later open. A transfer that began before the hide may finish: it holds its own
//      open file, and it is cut at the transfer deadline (at most 15 minutes; a full 150 MB clip
//      is allowed about 10.5), never longer. Copies in backups follow the backup retention (see /privacy).
//   3. finish_hidden_media_relocation: the database records the quarantine and confirms.
// Running the flow again on a hidden item skips step 1 and finishes the rest.
import { storedFiles } from "./delete.ts";
import type { ObjectStore } from "../storage/object-store.ts";

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

export type HideClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
  store: Pick<ObjectStore, "quarantine">;
};

export type HideOutcome =
  | { ok: true; result: "hidden" | "already_hidden" }
  | { ok: false; stage: "hide"; code: "forbidden" | "failed" }
  // Hidden from every view, but the files have not all been moved yet.
  | { ok: false; stage: "revoke"; code: "revoke_pending" };

export async function hideMediaFlow(client: HideClient, mediaId: string, reason: string): Promise<HideOutcome> {
  const hide = await client.rpc("hide_media", { p_media_id: mediaId, p_reason: reason });
  if (hide.error) {
    return { ok: false, stage: "hide", code: hide.error.code === "42501" ? "forbidden" : "failed" };
  }
  if (hide.data !== "hidden" && hide.data !== "already_hidden") return { ok: false, stage: "hide", code: "failed" };
  const revoked = await revokeHiddenMediaLinks(client, mediaId);
  return revoked.ok ? { ok: true, result: hide.data } : revoked;
}

// Steps 2 and 3 alone, for a hidden item whose move did not finish.
// Never hides anything itself.
export async function revokeHiddenMediaLinks(
  client: HideClient,
  mediaId: string,
): Promise<{ ok: true } | { ok: false; stage: "revoke"; code: "revoke_pending" }> {
  const pending = await client.rpc("hidden_media_files", { p_media_id: mediaId });
  const files = pending.error ? null : storedFiles(pending.data);
  if (!files) return { ok: false, stage: "revoke", code: "revoke_pending" };
  for (const { kind, id } of files) {
    try {
      await client.store.quarantine(kind, id);
    } catch {
      return { ok: false, stage: "revoke", code: "revoke_pending" };
    }
  }

  const finish = await client.rpc("finish_hidden_media_relocation", { p_media_id: mediaId });
  if (finish.error || (finish.data !== "revoked" && finish.data !== "already_revoked")) {
    return { ok: false, stage: "revoke", code: "revoke_pending" };
  }
  return { ok: true };
}
