import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";

export const metadata: Metadata = { title: "Drops" };

export default function StudioDropsPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Surf Drops"
        description="Your drops by beach and date will be listed here."
      />
      <StatePanel
        variant="empty"
        title="No drops yet"
        description="Drops will appear after sign-in and uploads ship. This shell does not load private data."
      />
    </div>
  );
}
