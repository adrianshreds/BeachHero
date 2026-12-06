import { createClient } from "@supabase/supabase-js";
import type { Pool } from "pg";
import { photographerGatewayToken } from "../better-auth/gateway-credentials.ts";
import { supabaseFetch } from "../supabase/fetch.ts";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "../supabase/env.ts";
import { readClipRevision, type StoredClip } from "./clip-storage-revision.ts";
import { createClipVerificationGate } from "./clip-verification-gate.ts";
import { makePublicRendition, type RenditionResult } from "./public-rendition.ts";
import { isUuid, MAX_CLIP_BYTES } from "./rules.ts";

type Preparation = "published" | "already_published" | Extract<RenditionResult, { ok: false }>["reason"];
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

export async function prepareStoredMedia(
  pool: Pool, owner: string, media: string, legacyOnly = false,
): Promise<Preparation> {
  try {
    const { rows: [source] } = await pool.query<StoredClip>(
      "select * from beachhero_private.publication_source($1, $2)", [owner, media],
    );
    if (!source) return "temporary";
    const revision = `${source.object_id}:${source.object_version}:${legacyOnly}`;
    return await admit(revision, source.object_size, async () => underDatabaseAdmission(pool, async (signal) => {
      const { rows: [destination] } = await pool.query<Reservation>(
        "select * from beachhero_private.reserve_media_rendition($1, $2)", [owner, media],
      );
      if (!destination) return "temporary";
      if (destination.ready) return "already_published";

      const origin = getPublicSupabaseUrl();
      const key = getPublicSupabaseKey();
      const sourceToken = await photographerGatewayToken(owner, { publication_source: source.storage_path });
      const bytes = await readClipRevision(origin, key, sourceToken, source,
        AbortSignal.any([signal, AbortSignal.timeout(35_000)]));
      if (!bytes || signal.aborted) return "temporary";
      const rendition = await makePublicRendition(bytes, source.content_type, signal, legacyOnly);
      if (!rendition.ok) return rendition.reason;
      if (signal.aborted) return "temporary";

      const writer = await photographerGatewayToken(owner, { rendition_path: destination.storage_path });
      const fetcher = supabaseFetch(origin);
      const client = createClient(origin, key, {
        accessToken: async () => writer,
        global: { fetch: (input, init) => fetcher(input, { ...init, signal }) },
      }).storage.from("media");
      if (destination.has_object) {
        // An interrupted or ambiguous write never becomes a public copy on
        // trust. Remove the uncommitted object and store verified bytes again.
        const { error } = await client.remove([destination.storage_path]);
        if (error) return "temporary";
      }
      const { buffer, byteOffset, length } = rendition.bytes;
      const upload = new Uint8Array(buffer as ArrayBuffer, byteOffset, length);
      const { data, error } = await client.upload(destination.storage_path, upload, {
        contentType: destination.content_type, upsert: false, cacheControl: "0",
      });
      if (error || !isUuid(data?.id) || signal.aborted) return "temporary";

      const { rows: [{ result }] } = await pool.query<{ result: Preparation | null }>(
        legacyOnly
          ? "select beachhero_private.finish_legacy_publication($1,$2,$3,$4,$5,$6,$7,$8,$9) as result"
          : "select beachhero_private.finish_media_publication($1,$2,$3,$4,$5,$6,$7,$8,$9) as result",
        [owner, media, source.object_id, source.object_version, source.object_etag, source.object_size,
          data.id, rendition.bytes.length, rendition.durationNs],
      );
      return result ?? "temporary";
    }));
  } catch {
    return "temporary";
  }
}
