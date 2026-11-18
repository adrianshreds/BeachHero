/**
 * HERO-80: measure a stored video on the server and record that measurement,
 * bound to the exact Storage object version, through service-role-only
 * database functions. finalize_media_upload, publish_owned_media and public
 * eligibility accept a video only when that binding matches the object stored
 * right now (supabase/migrations/20261118200000_hero80_trusted_video_duration.sql).
 *
 * Binding argument: Supabase Storage gives each upload or overwrite a new
 * random `version` and serves bytes by the version current at request time.
 * The object identity and location are read before and after the download,
 * and the bytes are downloaded from exactly that (bucket, name), never from a
 * path read earlier. If both reads name the same object, version and location,
 * the downloaded bytes are that version's bytes. The database re-checks the
 * identity against the row's current object under a row lock when recording.
 */
import {
  verifyStoredVideoDuration,
  type StorageDownloader,
  type StoredVideoCheck,
} from "@/lib/media/video-duration";

type RpcError = { code?: string; message?: string } | null;
/** Minimal shape of the service-role client this module calls. */
export type TrustedDurationRpc = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: RpcError }>;
};

type ObjectIdentity = {
  object_id: string;
  object_version: string | null;
  bucket_id: string;
  name: string;
};

const CHANGED_MESSAGE =
  "The stored video changed while BeachHero was checking it, so nothing changed. Try again in a moment.";
const UNAVAILABLE_MESSAGE =
  "BeachHero could not confirm the stored video's length right now, so nothing changed. Try again in a moment; the file will not be uploaded again.";

/** PostgREST: function not found (database predates HERO-80). */
const FUNCTION_MISSING = "PGRST202";

function readIdentity(data: unknown): ObjectIdentity | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.object_id !== "string") return null;
  if (d.object_version !== null && typeof d.object_version !== "string") return null;
  if (typeof d.bucket_id !== "string" || d.bucket_id.length === 0) return null;
  if (typeof d.name !== "string" || d.name.length === 0) return null;
  return {
    object_id: d.object_id,
    object_version: d.object_version as string | null,
    bucket_id: d.bucket_id,
    name: d.name,
  };
}

const same = (a: ObjectIdentity, b: ObjectIdentity) =>
  a.object_id === b.object_id &&
  a.object_version === b.object_version &&
  a.bucket_id === b.bucket_id &&
  a.name === b.name;

export async function measureAndRecordVideoDuration(
  admin: TrustedDurationRpc | null,
  storage: StorageDownloader,
  object: {
    mediaId: string;
    bucket: string;
    path: string;
    declaredByteSize: number | null;
    maxBytes: number;
  },
): Promise<StoredVideoCheck> {
  const unavailable = (message = UNAVAILABLE_MESSAGE): StoredVideoCheck => ({
    ok: false,
    verdict: "unavailable",
    message,
  });
  if (!admin) return unavailable();
  const measure = (location: { bucket: string; path: string }) =>
    verifyStoredVideoDuration(storage, {
      bucket: location.bucket,
      path: location.path,
      declaredByteSize: object.declaredByteSize,
      maxBytes: object.maxBytes,
    });

  let before: ObjectIdentity | null;
  try {
    const res = await admin.rpc("trusted_media_object_identity", { p_media_id: object.mediaId });
    if (res.error?.code === FUNCTION_MISSING) {
      // Rollout window: app deployed before the HERO-80 migration. The database
      // does not enforce a binding yet, so keep the HERO-43 app-path check.
      return await measure({ bucket: object.bucket, path: object.path });
    }
    if (res.error) return unavailable();
    before = readIdentity(res.data);
  } catch {
    return unavailable();
  }
  if (!before) return unavailable();

  // Measure the object the identity names, not the path read earlier.
  const check = await measure({ bucket: before.bucket_id, path: before.name });
  if (!check.ok) return check;

  try {
    const res = await admin.rpc("trusted_media_object_identity", { p_media_id: object.mediaId });
    const after = res.error ? null : readIdentity(res.data);
    if (!after) return unavailable();
    if (!same(before, after)) return unavailable(CHANGED_MESSAGE);
    const recorded = await admin.rpc("record_video_duration_verification", {
      p_media_id: object.mediaId,
      p_object_id: before.object_id,
      p_object_version: before.object_version,
      p_duration_units: check.units,
      p_duration_timescale: check.timescale,
    });
    if (recorded.error) {
      return /changed since it was measured/.test(recorded.error.message ?? "")
        ? unavailable(CHANGED_MESSAGE)
        : unavailable();
    }
  } catch {
    return unavailable();
  }
  return check;
}

/** finalize/publish RPC refusal text when the binding is missing or stale. */
export function isStaleDurationError(message: string | null | undefined): boolean {
  return /trusted server-measured video duration is missing or stale/.test(message ?? "");
}
