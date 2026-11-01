import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { primaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "Sessions" };

export default function SessionsPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Sessions"
        description="Self-reported surf sessions you log yourself. They are not GPS-verified."
        actions={
          <Link href="/app/sessions/new" className={primaryButtonClass}>
            Log a session
          </Link>
        }
      />
      <StatePanel
        variant="empty"
        title="No sessions yet"
        description="Your logged sessions will appear here after sign-in. This shell does not load private data."
      />
    </div>
  );
}
