import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "BeachHero rankings unavailable" };

export default function BeachHeroRankingsPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="BeachHero rankings unavailable"
        description="Claim-derived scoring has been retired."
      />
    </div>
  );
}
