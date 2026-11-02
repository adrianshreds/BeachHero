import type { Metadata } from "next";
import { FootageInboxList } from "@/components/footage-inbox";
import { PageHeader } from "@/components/page-header";
import { listFootageInbox } from "@/lib/media/footage-inbox";

export const metadata: Metadata = { title: "Your Footage" };

export default async function FootagePage() {
  const result = await listFootageInbox();

  return (
    <div className="space-y-8">
      <PageHeader
        title="Your Footage"
        description="Private candidates authorized for you. Public beach galleries stay separate, and beach/time overlap alone never grants access."
      />
      <FootageInboxList result={result} />
    </div>
  );
}
