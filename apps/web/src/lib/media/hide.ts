// Moderator hide of one media item, in three retryable steps:
//   1. hide_media: the item leaves every policy-checked view at once.
//   2. Storage API move to the quarantine path. The move clears the original
//      path at Storage. Earlier signed URLs may still be served from cache.
//   3. finish_hidden_media_relocation: the database confirms nothing is left at
//      the old path. This confirms the move, without checking provider caches.
// Running the flow again on a hidden item skips step 1 and finishes the rest.

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

export type HideClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
  storage: {
    from(bucket: string): {
      move(from: string, to: string): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
    };
  };
};

export type HideOutcome =
  | { ok: true; result: "hidden" | "already_hidden" }
  | { ok: false; stage: "hide"; code: "forbidden" | "failed" }
  // Hidden from every view, but links issued earlier may still work.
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

// Steps 2 and 3 alone, for a hidden item whose revocation did not finish.
// Never hides anything itself.
export async function revokeHiddenMediaLinks(
  client: HideClient,
  mediaId: string,
): Promise<{ ok: true } | { ok: false; stage: "revoke"; code: "revoke_pending" }> {
  const pending = await client.rpc("hidden_media_relocation", { p_media_id: mediaId });
  if (pending.error) return { ok: false, stage: "revoke", code: "revoke_pending" };
  const rows = Array.isArray(pending.data) ? (pending.data as { from_path?: unknown; to_path?: unknown }[]) : [];
  const move = rows[0];
  if (move && typeof move.from_path === "string" && typeof move.to_path === "string") {
    // A failed move is not trusted or reported here: step 3 decides from what
    // the database sees (a retry after an earlier, unconfirmed move succeeds).
    await client.storage.from("media").move(move.from_path, move.to_path);
  }

  const finish = await client.rpc("finish_hidden_media_relocation", { p_media_id: mediaId });
  if (finish.error || (finish.data !== "revoked" && finish.data !== "already_revoked")) {
    return { ok: false, stage: "revoke", code: "revoke_pending" };
  }
  return { ok: true };
}
