import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";

export const metadata: Metadata = { title: "Upload" };

export default function StudioUploadPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Upload"
        description="Upload placeholder. Media is private by default until you publish a moderated Surf Drop."
      />
      <StatePanel
        variant="empty"
        title="Uploads are not available yet"
        description="Single and bulk uploads arrive with HERO-9 / HERO-10 and require sign-in. This page accepts no files."
      />
    </div>
  );
}
