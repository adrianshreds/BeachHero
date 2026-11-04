import type { Metadata } from "next";
import { BeachCard } from "@/components/beach-card";
import { EmptyState } from "@/components/empty-state";
import { getAllBeaches } from "@/data/beaches";

export const metadata: Metadata = {
  title: "Beaches",
  description: "Directory of BeachHero-supported surf spots.",
};

export default function BeachesPage() {
  const beaches = getAllBeaches();

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <div className="max-w-2xl space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
          Surf beach directory
        </h1>
        <p className="text-base leading-7 text-zinc-600">
          Supported spots for BeachHero, including Costa Ballena beaches on
          Costa Rica’s south Pacific coast. This directory never includes
          private visits, GPS trails, or real-time attendance.
        </p>
      </div>

      {beaches.length === 0 ? (
        <div className="mt-10">
          <EmptyState
            title="No beaches listed"
            description="No beaches are configured yet."
          />
        </div>
      ) : (
        <div className="mt-10 grid gap-4 sm:grid-cols-2">
          {beaches.map((beach) => (
            <BeachCard key={beach.id} beach={beach} />
          ))}
        </div>
      )}
    </main>
  );
}
