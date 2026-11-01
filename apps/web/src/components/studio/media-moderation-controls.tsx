"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  keepMediaPrivateAction,
  requestMediaPublicationAction,
} from "@/app/actions/studio";
import { secondaryButtonClass } from "@/components/ui-links";

type MediaModerationControlsProps = {
  mediaId: string;
  visibility: string;
  moderationStatus: string;
  status: string;
};

export function MediaModerationControls({
  mediaId,
  visibility,
  moderationStatus,
  status,
}: MediaModerationControlsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  if (status !== "ready") {
    return (
      <p className="text-xs text-zinc-500">Upload status: {status}</p>
    );
  }

  if (moderationStatus === "approved") {
    return (
      <p className="text-xs text-emerald-800">
        Approved by moderation ({visibility}).
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-zinc-500">
        Visibility: {visibility}. Moderation: {moderationStatus}. Public gallery
        requires moderator approval.
      </p>
      <div className="flex flex-wrap gap-2">
        {visibility !== "public" ? (
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={pending}
            onClick={() => {
              startTransition(async () => {
                const result = await requestMediaPublicationAction(mediaId);
                setMessage(result.message ?? null);
                router.refresh();
              });
            }}
          >
            Request public review
          </button>
        ) : (
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={pending}
            onClick={() => {
              startTransition(async () => {
                const result = await keepMediaPrivateAction(mediaId);
                setMessage(result.message ?? null);
                router.refresh();
              });
            }}
          >
            Keep private
          </button>
        )}
      </div>
      {message ? <p className="text-xs text-zinc-600">{message}</p> : null}
    </div>
  );
}
