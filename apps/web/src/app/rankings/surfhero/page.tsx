import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { SampleBadge, SurfHeroBoardSection } from "@/components/ranking-tables";
import { StatePanel } from "@/components/state-panel";
import { getAllBeaches } from "@/data/beaches";
import { getSurfHeroBoards, RANKINGS_SAMPLE_NOTICE } from "@/data/rankings";

export const metadata: Metadata = {
  title: "SurfHero rankings",
  description:
    "Provisional per-beach monthly SurfHero surfer rankings. Sample data only.",
};

export default function SurfHeroRankingsPage() {
  const boards = getSurfHeroBoards(getAllBeaches());

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="SurfHero · surfers"
        title="SurfHero rankings"
        description={
          <>
            Per-beach monthly standings based on approved hours. Only public
            aggregate fields are shown — never individual session times or
            locations. <SampleBadge />
          </>
        }
      />
      <p className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
        {RANKINGS_SAMPLE_NOTICE} Self-reported or media-discovery sessions do
        not award hours automatically.
      </p>
      {boards.length === 0 ? (
        <StatePanel
          variant="empty"
          title="No beaches to rank yet"
          description="Rankings appear per beach once the directory is live."
        />
      ) : (
        <div className="space-y-10">
          {boards.map((board) => (
            <SurfHeroBoardSection key={board.beachSlug} board={board} />
          ))}
        </div>
      )}
    </div>
  );
}
