import "server-only";
import { betterAuthRuntime } from "@/lib/better-auth/config";
import { createClient } from "@/lib/supabase/server";
import { measureClip } from "./clip-duration";
import { MAX_UPLOAD_BYTES } from "./rules";

type StoredClip = {
  object_id: string;
  object_version: string;
  object_size: number;
  storage_path: string;
  content_type: string;
};

type Verification = "verified" | "too_long" | "unreadable" | "temporary";

async function readStoredClip(path: string, expected: number) {
  if (!Number.isSafeInteger(expected) || expected < 1 || expected > MAX_UPLOAD_BYTES) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from("media")
    .download(path, {}, { signal: AbortSignal.timeout(12_000) }).asStream();
  if (error || !data) return null;

  const reader = data.getReader();
  const bytes = Buffer.alloc(expected);
  let received = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return received === expected ? bytes : null;
      if (value.length > expected - received) return null;
      bytes.set(value, received);
      received += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function verifyStoredClip(owner: string, media: string): Promise<Verification> {
  try {
    const { pool } = betterAuthRuntime();
    const { rows: [object] } = await pool.query<StoredClip>(
      "select * from beachhero_private.clip_object_for_verification($1, $2)", [owner, media],
    );
    if (!object) return "temporary";
    const bytes = await readStoredClip(object.storage_path, object.object_size);
    if (!bytes) return "temporary";
    const measured = await measureClip(bytes, object.content_type);
    if (!measured.ok) return measured.reason;

    const { rows: [{ recorded }] } = await pool.query<{ recorded: boolean }>(
      "select beachhero_private.record_clip_verification($1, $2, $3, $4, $5, $6) as recorded",
      [owner, media, object.object_id, object.object_version, object.object_size, measured.nanoseconds],
    );
    return recorded ? "verified" : "temporary";
  } catch {
    return "temporary";
  }
}
