import "server-only";
import type { Pool } from "pg";
import { betterAuthRuntime } from "@/lib/better-auth/config";
import { photographerGatewayToken } from "@/lib/better-auth/tokens";
import { getPublicSupabaseKey, getPublicSupabaseUrl } from "@/lib/supabase/env";
import { measureClip } from "./clip-duration";
import { readClipRevision, type StoredClip } from "./clip-storage-revision";
import { createClipVerificationGate } from "./clip-verification-gate";

type Verification = "verified" | "too_long" | "unreadable" | "temporary";

// Separate from Storage and account-deletion advisory lock keys.
const admissionNamespace = 0x4248434c;
const admit = createClipVerificationGate<Verification>(2, 64 * 1024 * 1024, "temporary");

async function underDatabaseAdmission(pool: Pool, revision: string, work: (signal: AbortSignal) => Promise<Verification>) {
  const lease = await pool.connect();
  const controller = new AbortController();
  const onError = () => controller.abort();
  lease.on("error", onError);
  let discard = false;
  try {
    await lease.query("begin");
    await lease.query("set local idle_in_transaction_session_timeout = '30s'");
    const { rows: [{ acquired }] } = await lease.query<{ acquired: boolean }>(`
      select pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('beachhero.clip:' || $1, 0)) as acquired`, [revision]);
    if (!acquired) return "temporary";
    // Two project-wide slots limit work across app processes. Neither query
    // waits for a slot or another worker of the same revision.
    for (const slot of [1, 2]) {
      const { rows: [{ ready }] } = await lease.query<{ ready: boolean }>(
        "select pg_catalog.pg_try_advisory_xact_lock($1, $2) as ready", [admissionNamespace, slot],
      );
      if (ready) return await work(controller.signal);
    }
    return "temporary";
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

export async function verifyStoredClip(owner: string, media: string): Promise<Verification> {
  try {
    const { pool } = betterAuthRuntime();
    const { rows: [object] } = await pool.query<StoredClip>(
      "select * from beachhero_private.clip_object_for_verification($1, $2)", [owner, media],
    );
    if (!object) return "temporary";
    const revision = `${object.object_id}:${object.object_version}`;
    return await admit(revision, object.object_size, async () => underDatabaseAdmission(pool, revision, async (signal) => {
      const token = await photographerGatewayToken(owner);
      const bytes = await readClipRevision(getPublicSupabaseUrl(), getPublicSupabaseKey(), token, object,
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
      if (!bytes || signal.aborted) return "temporary";
      const measured = await measureClip(bytes, object.content_type, signal);
      if (!measured.ok) return measured.reason;
      if (signal.aborted) return "temporary";

      const { rows: [{ recorded }] } = await pool.query<{ recorded: boolean }>(
        "select beachhero_private.record_clip_verification($1, $2, $3, $4, $5, $6, $7) as recorded",
        [owner, media, object.object_id, object.object_version, object.object_size, measured.nanoseconds, object.object_etag],
      );
      return recorded && !signal.aborted ? "verified" : "temporary";
    }));
  } catch {
    return "temporary";
  }
}
