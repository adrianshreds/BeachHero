import type { Pool } from "pg";
import { createDb } from "../db/client.ts";
import { appPool } from "../db/pool.ts";
import type { Db, ObjectScope } from "../db/types.ts";
import { putAndRegister } from "../db/objects.ts";
import { mediaStore } from "../storage/index.ts";
import type { ObjectStore } from "../storage/object-store.ts";
import { createClipVerificationGate } from "./clip-verification-gate.ts";
import { makePublicRendition, type RenditionResult } from "./public-rendition.ts";
import { MAX_CLIP_BYTES } from "./rules.ts";
import { looksLikeMedia, readHead } from "./signature.ts";
import { strongEtag } from "./storage-object.ts";

type Preparation = "published" | "already_published" | "rate_limited" | Extract<RenditionResult, { ok: false }>["reason"];
type StoredClip = {
  object_id: string; object_version: string; object_size: number; storage_path: string;
  content_type: string; object_etag: string; kind: string;
};
type Reservation = { storage_path: string; content_type: string; ready: boolean; has_object: boolean };

// One decode/transcode at a time project-wide. A full-size clip takes one
// input buffer, one output buffer and a bounded isolated child process.
const admit = createClipVerificationGate<Preparation>(1, MAX_CLIP_BYTES, "temporary");

async function underDatabaseAdmission(pool: Pool, work: (signal: AbortSignal) => Promise<Preparation>) {
  const lease = await pool.connect();
  const controller = new AbortController();
  const onError = () => controller.abort();
  lease.on("error", onError);
  let discard = false;
  try {
    await lease.query("begin");
    await lease.query("set local idle_in_transaction_session_timeout = '180s'");
    const { rows: [{ acquired }] } = await lease.query<{ acquired: boolean }>(
      "select pg_catalog.pg_try_advisory_xact_lock(1112032076, 1) as acquired",
    );
    return acquired ? await work(AbortSignal.any([controller.signal, AbortSignal.timeout(155_000)])) : "temporary";
  } finally {
    try {
      await lease.query("rollback");
    } catch {
      discard = true;
    }
    lease.off("error", onError);
    lease.release(discard || controller.signal.aborted);
  }
}

type Deps = { store?: ObjectStore; scoped?: (owner: string, scope: ObjectScope) => Db };

/**
 * Per-account fairness in front of the single project-wide slot: one attempt at a time per account, a
 * cooldown for media that failed for good, an hourly cap, and a look at the file's first bytes before
 * it can occupy the slot. A junk file therefore costs its owner attempts, not other accounts the slot.
 * The legacy backfill is an operator batch, not an account's request, and skips these limits.
 */
export async function prepareStoredMedia(
  pool: Pool, owner: string, media: string, legacyOnly = false, deps: Deps = {},
): Promise<Preparation> {
  const store = deps.store ?? mediaStore();
  const scoped = deps.scoped ?? ((account, scope) => createDb(appPool(), { role: "authenticated", account, scope }));
  let ranWork = false;
  let limited = false;
  let outcome: Preparation = "temporary";
  try {
    const { rows: [source] } = await pool.query<StoredClip>(
      "select * from beachhero_private.publication_source($1, $2)", [owner, media],
    );
    if (!source) return "temporary";
    if (!legacyOnly) {
      const { rows: [{ verdict }] } = await pool.query<{ verdict: string }>(
        "select beachhero_private.begin_publication_attempt($1, $2) as verdict", [owner, media]);
      if (verdict === "busy") return "temporary";
      if (verdict !== "ok") return "rate_limited";
      limited = true;
    }
    const sourceEtag = strongEtag(source.object_etag);
    if (!sourceEtag) return outcome = "temporary";
    if (!legacyOnly) {
      // Not the clip's whole length, only its first bytes: a file that is plainly not what it claims
      // never waits for the slot.
      const head = await store.open("original", source.object_id,
        { size: source.object_size, etag: sourceEtag, contentType: source.content_type },
        { start: 0, end: Math.min(15, source.object_size - 1) }, AbortSignal.timeout(5_000))
        .then((response) => readHead(response, 16)).catch(() => null);
      if (head && head.length > 0 && !looksLikeMedia(source.content_type, head)) {
        return outcome = source.kind === "clip" ? "unreadable" : "photo_unreadable";
      }
    }
    const revision = `${source.object_id}:${source.object_version}:${legacyOnly}`;
    return outcome = await admit(revision, source.object_size, async () => underDatabaseAdmission(pool, async (signal) => {
      ranWork = true;
      return outcome = await work(signal);
    }));

    async function work(signal: AbortSignal): Promise<Preparation> {
      const { rows: [destination] } = await pool.query<Reservation>(
        "select * from beachhero_private.reserve_media_rendition($1, $2)", [owner, media],
      );
      if (!destination) return "temporary";
      if (destination.ready) return "already_published";

      const bytes = await store.readAll("original", source.object_id,
        { size: source.object_size, etag: sourceEtag!, contentType: source.content_type },
        AbortSignal.any([signal, AbortSignal.timeout(35_000)]));
      if (!bytes || signal.aborted) return "temporary";
      const rendition = await makePublicRendition(bytes, source.content_type, signal, legacyOnly);
      if (!rendition.ok) return rendition.reason;
      if (signal.aborted) return "temporary";

      const writer = scoped(owner, { rendition_path: destination.storage_path });
      if (destination.has_object) {
        // An interrupted or ambiguous write never becomes a public copy on
        // trust. Remove the uncommitted file and store verified bytes again.
        const stale = await writer.query<{ id: string }>(
          "select id::text as id from storage.objects where bucket_id = 'media' and name = $1",
          [destination.storage_path], { signal, operation: "object.delete" });
        if (stale.error) return "temporary";
        for (const { id } of stale.data ?? []) {
          const gone = await writer.query("delete from storage.objects where id = $1", [id], { signal, operation: "object.delete" });
          if (gone.error) return "temporary";
          try { await store.remove("rendition", id); } catch { return "temporary"; }
        }
      }
      const output = rendition.bytes;
      const stored = await putAndRegister({
        store, db: writer, kind: "rendition", path: destination.storage_path, owner,
        contentType: destination.content_type, maxBytes: output.length, expectedSize: output.length, signal,
        body: new Blob([new Uint8Array(output.buffer as ArrayBuffer, output.byteOffset, output.length)]).stream(),
      });
      if (!stored.ok || signal.aborted) return "temporary";

      const { rows: [{ result }] } = await pool.query<{ result: Preparation | null }>(
        legacyOnly
          ? "select beachhero_private.finish_legacy_publication($1,$2,$3,$4,$5,$6,$7,$8,$9) as result"
          : "select beachhero_private.finish_media_publication($1,$2,$3,$4,$5,$6,$7,$8,$9) as result",
        [owner, media, source.object_id, source.object_version, source.object_etag, source.object_size,
          stored.id, rendition.bytes.length, rendition.durationNs],
      );
      return result ?? "temporary";
    }
  } catch {
    return "temporary";
  } finally {
    if (limited) {
      // Whatever happened, the attempt ends here. A slot that was never granted is not held against the account.
      await pool.query("select beachhero_private.finish_publication_attempt($1, $2, $3)",
        [owner, media, ranWork || outcome !== "temporary" ? outcome : "deferred"]).catch(() => undefined);
    }
  }
}
