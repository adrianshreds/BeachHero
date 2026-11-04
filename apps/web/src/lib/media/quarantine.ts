import "server-only";

/**
 * Server-only HERO-19 Storage quarantine for takedown / owner withdrawal /
 * reinstate. Uses the service-role admin client. Status blocks access first;
 * quarantine invalidates outstanding path-bound signed URLs.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import {
  completePendingQuarantine,
  loadActiveRetentionEvent,
  restoreQuarantinedMediaObject,
  type QuarantineLocation,
} from "@/lib/media/quarantine-storage";

export type QuarantineResult =
  | { ok: true; location: QuarantineLocation }
  | { ok: false; pending: true; error: string };

export type RestoreResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * After take_down_media_asset / withdraw_own_media_asset: move bytes into
 * quarantine and record done. On failure the event stays pending (retryable).
 */
export async function quarantineRetentionEvent(
  eventId: string,
  sourceBucket: string,
  sourcePath: string,
): Promise<QuarantineResult> {
  const admin = createAdminClient();
  try {
    const location = await completePendingQuarantine(admin, {
      eventId,
      sourceBucket,
      sourcePath,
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
 * Before reinstate_media_asset: move quarantined bytes back to the original key.
 * If quarantine never completed, confirms original is still present.
 * If move-back fails, caller must not reinstate.
 */
export async function restoreMediaBeforeReinstate(
  mediaId: string,
): Promise<RestoreResult> {
  const admin = createAdminClient();
  try {
    const event = await loadActiveRetentionEvent(admin, mediaId);
    if (!event) {
      return { ok: false, error: "no active retention event" };
    }

    if (event.quarantineStatus === "done") {
      if (!event.quarantineBucket || !event.quarantinePath) {
        return { ok: false, error: "quarantine location missing" };
      }
      await restoreQuarantinedMediaObject(admin, {
        quarantineBucket: event.quarantineBucket,
        quarantinePath: event.quarantinePath,
        destBucket: event.previousBucket,
        destPath: event.previousPath,
      });
      return { ok: true };
    }

    // Pending: bytes should still be at the original key.
    const listed = await admin.storage
      .from(event.previousBucket)
      .download(event.previousPath);
    if (listed.error || !listed.data) {
      return {
        ok: false,
        error:
          "quarantine still pending and original object is missing; reconcile quarantine before reinstate",
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "restore before reinstate failed",
    };
  }
}

export async function loadRetentionPathsForEvent(eventId: string): Promise<{
  sourceBucket: string;
  sourcePath: string;
} | null> {
  const admin = createAdminClient();
  const loaded = await admin
    .from("media_takedown_events")
    .select("previous_storage_bucket, previous_storage_path")
    .eq("id", eventId)
    .maybeSingle();
  if (
    loaded.error ||
    !loaded.data?.previous_storage_bucket ||
    !loaded.data.previous_storage_path
  ) {
    return null;
  }
  return {
    sourceBucket: loaded.data.previous_storage_bucket,
    sourcePath: loaded.data.previous_storage_path,
  };
}
