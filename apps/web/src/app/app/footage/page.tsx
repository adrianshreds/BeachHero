import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";

export const metadata: Metadata = { title: "Your Footage" };

export default function FootagePage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Your Footage"
        description="Footage inbox placeholder. Private match candidates are only shown to you after you opt in and sign in."
      />
      <StatePanel
        variant="empty"
        title="No footage to review"
        description="Matching is opt-in and not enabled in this shell. No private media is loaded here."
      />
    </div>
  );
}
