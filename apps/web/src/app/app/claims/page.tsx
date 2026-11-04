import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { StatePanel } from "@/components/state-panel";

export const metadata: Metadata = { title: "Claims" };

export default function ClaimsPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Claims"
        description="Status of your “That’s me” claims. Claims require independent photographer verification."
      />
      <StatePanel
        variant="empty"
        title="No claims yet"
        description="When you request “That’s me” on footage, status appears here. Needs photographer verification."
      />
    </div>
  );
}
