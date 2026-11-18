"use client";

import Link from "next/link";
import { useEffect } from "react";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export default function ModerationError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <StatePanel
      variant="error"
      title="Something went wrong loading this page."
      action={
        <div className="flex flex-col gap-3 sm:flex-row">
          <button type="button" onClick={() => retry()} className={primaryButtonClass}>
            Try again
          </button>
          <Link href="/mod" className={secondaryButtonClass}>
            Back to moderation
          </Link>
        </div>
      }
    />
  );
}
