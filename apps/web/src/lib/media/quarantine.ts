import "server-only";

/**
 * Server-only HERO-19 Storage quarantine for takedown / owner withdrawal /
 * reinstate. Uses the service-role admin client. Status blocks access first;
 * quarantine invalidates outstanding path-bound signed URLs.
 *
 * Reinstate: begin_media_reinstatement (authz) → Storage restore →
 * complete_media_reinstatement. Never move bytes before authorization.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import {
  completePendingQuarantine,
  completeRestoringReinstatement,
  loadActiveRetentionEvent,
  loadRetentionEventById,
  type QuarantineLocation,
} from "@/lib/media/quarantine-storage";

export type QuarantineResult =
  | { ok: true; location: QuarantineLocation }
  | { ok: false; pending: true; error: string };

export type RestoreResult =
  | { ok: true; eventId: string }
  | { ok: false; error: string };

/**
 * After take_down_media_asset / withdraw_own_media_asset: move bytes into
 * quarantine and record done. On failure the event stays pending (retryable).
 */
export async function quarantineRetentionEvent(
  eventId: string,
  sourceBucket: string,
  sourcePath: string,
  quarantineBucket?: string | null,
  quarantinePath?: string | null,
): Promise<QuarantineResult> {
  const admin = createAdminClient();
  try {
    const location = await completePendingQuarantine(admin, {
      eventId,
      sourceBucket,
      sourcePath,
      quarantineBucket,
      quarantinePath,
    });
    return { ok: true, location };
  } catch (err) {
    return {
      ok: false,
      pending: true,
      error: err instanceof Error ? err.message : "quarantine failed",
    };
  }
}

/**
 * After begin_media_reinstatement: idempotent Storage restore then complete RPC.
 * On failure the event stays restoring for ops reconcile.
 */
export async function finishMediaReinstatement(
  eventId: string,
): Promise<RestoreResult> {
  const admin = createAdminClient();
  try {
    const event = await loadRetentionEventById(admin, eventId);
    if (!event) {
      return { ok: false, error: "no active retention event" };
    }
    if (event.reinstateStatus !== "restoring") {
      return { ok: false, error: "event is not restoring" };
    }
    await completeRestoringReinstatement(admin, event);
    return { ok: true, eventId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "reinstatement restore/complete failed",
    };
  }
}

export async function loadRetentionPathsForEvent(eventId: string): Promise<{
  sourceBucket: string;
  sourcePath: string;
  quarantineBucket: string | null;
  quarantinePath: string | null;
} | null> {
  const admin = createAdminClient();
  const loaded = await admin
    .from("media_takedown_events")
    .select(
      "previous_storage_bucket, previous_storage_path, quarantine_storage_bucket, quarantine_storage_path",
    )
    .eq("id", eventId)
    .maybeSingle();
  if (
    loaded.error ||
    !loaded.data?.previous_storage_bucket ||
    !loaded.data?.previous_storage_path
  ) {
    return null;
  }
  return {
    sourceBucket: loaded.data.previous_storage_bucket,
    sourcePath: loaded.data.previous_storage_path,
    quarantineBucket: loaded.data.quarantine_storage_bucket,
    quarantinePath: loaded.data.quarantine_storage_path,
  };
}

export async function loadActiveEventForMedia(mediaId: string) {
  const admin = createAdminClient();
  return loadActiveRetentionEvent(admin, mediaId);
}
