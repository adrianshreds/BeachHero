import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import {
  BeachHeroBoardSection,
  SampleBadge,
} from "@/components/ranking-tables";
import { getBeachHeroBoard, RANKINGS_SAMPLE_NOTICE } from "@/data/rankings";

export const metadata: Metadata = {
  title: "BeachHero rankings",
  description:
    "Provisional monthly BeachHero photographer rankings. Sample data only.",
};

export default function BeachHeroRankingsPage() {
  const board = getBeachHeroBoard();

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="BeachHero · photographers"
        title="BeachHero rankings"
        description={
          <>
            Monthly photographer standings from published, approved Surf Drops.
            Public aggregate fields only. <SampleBadge />
          </>
        }
      />
      <p className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
        {RANKINGS_SAMPLE_NOTICE} Scoring rules are not final (HERO-18).
      </p>
      <BeachHeroBoardSection board={board} />
    </div>
  );
}
