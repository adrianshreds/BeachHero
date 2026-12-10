// Unhide of one hidden media item (a moderator on /mod or /media/[id], or the operator tool), the
// reverse of hide.ts in retryable steps:
//   1. unhide_media_check: refuses an expired item, one being deleted, one whose owner is no longer
//      active, and anything that is not hidden. Nothing changes.
//   2. The files move back from quarantine into the live tree (never over an existing live file).
//      The item is still hidden, so every public request is still refused: each one is authorized
//      afresh against the row, whatever the files' state.
//   3. Every file is checked on disk.
//   4. finish_unhide_media: under the row lock the database re-checks the item and its file registry,
//      publishes it again (published_at and expires_at untouched) and writes one audit row.
//   5. The files are checked once more. A hide that ran at the same moment may have moved one back to
//      quarantine after step 3; a still-published item gets it back, so a published item never keeps
//      a quarantined file.
// When step 4 refuses, the files go back to quarantine and the item stays hidden; when it refuses
// because the owner is deleting the item, the files are left for the delete flow, which removes both
// places. When a step fails,
// the item stays hidden with its files wherever they are, and running the flow again finishes the work.
// Works whether or not the original hide finished moving the files.
import { storedFiles } from "./delete.ts";
import type { ObjectKind, ObjectStore } from "../storage/object-store.ts";

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

export type UnhideClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult>;
  store: Pick<ObjectStore, "unquarantine" | "quarantine" | "stat">;
};

// "not_found" comes only from the operator functions; moderators get "unavailable" for an unknown id.
export type UnhideRefusal = "expired" | "deleting" | "unavailable" | "files_missing" | "not_found";

export type UnhideOutcome =
  | { ok: true; result: "unhidden" | "already_visible" }
  | { ok: false; stage: "check"; code: "forbidden" | "failed" | UnhideRefusal }
  // Still hidden (public requests refused); moving the files back or the final step did not finish.
  | { ok: false; stage: "restore"; code: "restore_pending" }
  | { ok: false; stage: "finish"; code: "forbidden" | UnhideRefusal };

type File = { kind: ObjectKind; id: string };

const REFUSALS = new Set<string>(["expired", "deleting", "unavailable", "files_missing", "not_found"]);
const PENDING = { ok: false, stage: "restore", code: "restore_pending" } as const;

async function listFiles(client: UnhideClient, mediaId: string): Promise<File[] | null> {
  const listed = await client.rpc("unhide_media_files", { p_media_id: mediaId });
  return listed.error ? null : storedFiles(listed.data);
}

async function check(client: UnhideClient, mediaId: string) {
  const result = await client.rpc("unhide_media_check", { p_media_id: mediaId });
  if (result.error) return result.error.code === "42501" ? "forbidden" : "failed";
  return typeof result.data === "string" ? result.data : "failed";
}

// Best effort: a file left live under a hidden item is still refused to the public, and the next
// hide or unhide run moves it again.
async function requarantine(client: UnhideClient, files: File[]) {
  for (const { kind, id } of files) await client.store.quarantine(kind, id).catch(() => undefined);
}

async function allLive(client: UnhideClient, files: File[]) {
  for (const { kind, id } of files) {
    try {
      if (!await client.store.stat(kind, id)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// Moves every file live. "absent" when a file is in neither place; null on a storage error.
async function restore(client: UnhideClient, files: File[]): Promise<"moved" | "absent" | null> {
  for (const { kind, id } of files) {
    try {
      if (await client.store.unquarantine(kind, id) === "absent") return "absent";
    } catch {
      return null;
    }
  }
  return "moved";
}

// The item is published: make sure its files are live (a hide that raced the unhide may have moved
// one), and hand them back to quarantine only if the item was hidden again meanwhile. Moving files
// into quarantine is always followed by another look: another unhide may have published the item
// between that check and the move, and a published item must never keep a quarantined file.
const REPAIR_ROUNDS = 4;
async function repair(client: UnhideClient, mediaId: string): Promise<UnhideOutcome> {
  const files = await listFiles(client, mediaId);
  if (!files) return PENDING;
  for (let round = 0; round < REPAIR_ROUNDS; round++) {
    const restored = await restore(client, files) === "moved" && await allLive(client, files);
    const state = await check(client, mediaId);
    if (state === "already_visible") return restored ? { ok: true, result: "already_visible" } : PENDING;
    if (state === "forbidden" || state === "failed") return PENDING;
    if (state !== "ready" && state !== "expired") return { ok: true, result: "already_visible" };
    // Hidden again by someone else after the publish: their hide owns the files now.
    await requarantine(client, files);
    const after = await check(client, mediaId);
    if (after === "forbidden" || after === "failed") return PENDING;
    if (after !== "already_visible") return { ok: true, result: "already_visible" };
    // Published again meanwhile: the files go back live (next round).
  }
  return PENDING;
}

export async function unhideMediaFlow(client: UnhideClient, mediaId: string, reason?: string): Promise<UnhideOutcome> {
  const state = await check(client, mediaId);
  if (state === "forbidden" || state === "failed") return { ok: false, stage: "check", code: state };
  if (state === "already_visible") return repair(client, mediaId);
  if (REFUSALS.has(state)) return { ok: false, stage: "check", code: state as UnhideRefusal };
  if (state !== "ready") return { ok: false, stage: "check", code: "failed" };

  const files = await listFiles(client, mediaId);
  if (!files) return PENDING;
  if (!files.some((file) => file.kind === "original") || !files.some((file) => file.kind === "rendition")) {
    return { ok: false, stage: "check", code: "files_missing" };
  }

  const moved = await restore(client, files);
  if (moved === null) return PENDING;
  if (moved === "absent") {
    // An owner's delete that started meanwhile removes every copy itself: nothing goes back.
    if (await check(client, mediaId) === "deleting") return { ok: false, stage: "check", code: "deleting" };
    await requarantine(client, files);
    return { ok: false, stage: "check", code: "files_missing" };
  }
  if (!await allLive(client, files)) return PENDING;

  const finish = await client.rpc("finish_unhide_media", { p_media_id: mediaId, p_reason: reason ?? null });
  if (finish.error) {
    if (finish.error.code === "42501") {
      await requarantine(client, files);
      return { ok: false, stage: "finish", code: "forbidden" };
    }
    // Unknown whether it committed: leave the files live. Hidden or published, both are safe, and a
    // retry settles which.
    return PENDING;
  }
  if (finish.data === "already_visible") return repair(client, mediaId);
  if (typeof finish.data === "string" && REFUSALS.has(finish.data)) {
    // Deleting: the delete flow removes the live and quarantined copies. Moving a file back into
    // quarantine here could put it where a delete that already ran would never look again.
    if (finish.data !== "deleting") await requarantine(client, files);
    return { ok: false, stage: "finish", code: finish.data as UnhideRefusal };
  }
  if (finish.data !== "unhidden") return PENDING;

  if (await allLive(client, files)) return { ok: true, result: "unhidden" };
  // A hide ran in between: put the files back if the item is still published, then look again.
  const repaired = await repair(client, mediaId);
  return repaired.ok ? { ok: true, result: "unhidden" } : repaired;
}
