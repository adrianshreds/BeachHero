import type { Metadata } from "next";
import { BeachCard } from "@/components/beach-card";
import { EmptyState } from "@/components/empty-state";
import { getAllBeaches } from "@/data/beaches";

export const metadata: Metadata = {
  title: "Beaches",
  description: "Directory of BeachHero surf spots.",
};

export default function BeachesPage() {
  const beaches = getAllBeaches();

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <div className="max-w-2xl space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
          Beaches
        </h1>
        <p className="text-base leading-7 text-zinc-600">
          Public spots with galleries and SurfHero rankings. Pages never show
          live attendance or private visits.
        </p>
      </div>

      {beaches.length === 0 ? (
        <div className="mt-10">
          <EmptyState
            title="No beaches listed"
            description="Beach listings will appear here when available."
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
