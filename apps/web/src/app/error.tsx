"use client";

import Link from "next/link";
import { useEffect } from "react";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass, secondaryButtonClass } from "@/components/ui-links";

export default function RootError({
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
    <main className="mx-auto w-full max-w-5xl px-4 py-16 sm:px-6">
      <StatePanel
        variant="error"
        title="Something went wrong loading this page."
        action={
          <div className="flex flex-col gap-3 sm:flex-row">
            <button type="button" onClick={() => retry()} className={primaryButtonClass}>
              Try again
            </button>
            <Link href="/" className={secondaryButtonClass}>
              Back to home
            </Link>
          </div>
        }
      />
    </main>
  );
}
