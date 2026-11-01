import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";
import { secondaryButtonClass } from "@/components/ui-links";

export const metadata: Metadata = { title: "Moderation" };

export default function ModHomePage() {
  return (
    <>
      <PageHeader
        eyebrow="Moderators"
        title="Moderation"
        description="Restricted to moderator accounts. Role-based access control ships with HERO-6; moderation tooling ships with HERO-19."
      />
      <StatePanel
        variant="empty"
        title="Moderator access required"
        description="This is a placeholder. No reports, claims, or media are loaded here, and the page grants no moderation powers."
        action={
          <Link href="/" className={secondaryButtonClass}>
            Back to home
          </Link>
        }
      />
    </>
  );
}
