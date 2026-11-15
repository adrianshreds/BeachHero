"use client";

import { useSyncExternalStore } from "react";
import { getOwnerMediaStatusAction } from "@/app/actions/owner-media-status";
import { secondaryButtonClass } from "@/components/ui-links";
import {
  createUploadStatusChecker,
  describeStatusObservation,
  formatObservedTime,
  type UploadStatusChecker,
} from "@/lib/media/upload-status-check";

/**
 * Default checker transport: the reviewed read-only owner status action.
 * Only the function reference is passed here; it is invoked solely by
 * `checker.request()` on an explicit click (never on render, never polled).
 * A rejected call surfaces as a transport observation.
 */
export function createDefaultUploadStatusChecker(): UploadStatusChecker {
  return createUploadStatusChecker(getOwnerMediaStatusAction);
}

type UploadStatusCheckProps = {
  checker: UploadStatusChecker;
  mediaId: string;
  fileName: string;
  /** Disable while an upload/retry for this entry is running. */
  disabled?: boolean;
};

/**
 * Explicit, user-triggered "Check status" for one retained media id.
 * Observational only: it shows what a read saw and changes nothing.
 */
export function UploadStatusCheck({ checker, mediaId, fileName, disabled }: UploadStatusCheckProps) {
  const statusId = `upload-status-${mediaId}`;
  const snapshot = useSyncExternalStore(checker.subscribe, checker.getSnapshot, checker.getSnapshot);
  const entry = snapshot[mediaId];
  const checking = Boolean(entry?.checking);
  const last = entry?.last;

  return (
    <div className="mt-2 flex flex-col gap-2" data-status-check={mediaId}>
      <button
        type="button"
        className={`${secondaryButtonClass} min-h-11 self-start`}
        disabled={disabled || checking}
        aria-describedby={statusId}
        aria-label={`${checking ? "Checking status" : "Check status"}: ${fileName}`}
        onClick={() => {
          checker.request(mediaId);
        }}
      >
        {checking ? "Checking status…" : "Check status"}
      </button>
      <div id={statusId} role="status" aria-live="polite" className="text-xs text-zinc-700">
        {checking ? <p>Checking status… This only reads; it does not change or retry anything.</p> : null}
        {last ? (
          <>
            <p className="font-medium text-zinc-900">
              {checking ? "Previous check" : "Last check"}, received {formatObservedTime(last.receivedAt)}:
            </p>
            {describeStatusObservation(last).map((line) => (
              <p key={line}>{line}</p>
            ))}
            <p>This check is information only. It does not complete, publish, or remove this upload, and this entry stays here.</p>
          </>
        ) : checking ? null : (
          <p>Check status reads the current server record once. It does not retry, publish, or change anything.</p>
        )}
      </div>
    </div>
  );
}
