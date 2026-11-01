import { StatePanel } from "@/components/state-panel";
import type { BeachHeroBoard, SurfHeroBoard } from "@/data/rankings";

const thClass =
  "px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-zinc-500";
const tdClass = "px-4 py-3 text-sm text-zinc-800";

export function SampleBadge() {
  return (
    <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
      Sample · provisional
    </span>
  );
}

export function SurfHeroBoardSection({ board }: { board: SurfHeroBoard }) {
  const headingId = `surfhero-${board.beachSlug}`;

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="text-lg font-semibold text-zinc-900">
          {board.beachName}
        </h2>
        <p className="text-sm text-zinc-500">{board.periodLabel}</p>
      </div>
      {board.entries.length === 0 ? (
        <StatePanel
          variant="empty"
          title={`No ranked surfers at ${board.beachName} yet`}
          description="Rankings appear once approved hours exist for this beach and month."
        />
      ) : (
        <div className="overflow-x-auto border border-zinc-200 bg-white">
          <table className="min-w-full divide-y divide-zinc-200">
            <caption className="sr-only">
              Sample SurfHero ranking for {board.beachName}, {board.periodLabel}
            </caption>
            <thead className="bg-zinc-50">
              <tr>
                <th scope="col" className={thClass}>
                  Rank
                </th>
                <th scope="col" className={thClass}>
                  Surfer
                </th>
                <th scope="col" className={thClass}>
                  Approved hours (sample)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {board.entries.map((entry) => (
                <tr key={entry.rank}>
                  <td className={tdClass}>{entry.rank}</td>
                  <td className={tdClass}>{entry.displayName}</td>
                  <td className={tdClass}>{entry.approvedHours}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function BeachHeroBoardSection({ board }: { board: BeachHeroBoard }) {
  if (board.entries.length === 0) {
    return (
      <StatePanel
        variant="empty"
        title="No ranked photographers yet"
        description="Rankings appear once photographers publish approved Surf Drops."
      />
    );
  }

  return (
    <div className="overflow-x-auto border border-zinc-200 bg-white">
      <table className="min-w-full divide-y divide-zinc-200">
        <caption className="sr-only">
          Sample BeachHero photographer ranking, {board.periodLabel}
        </caption>
        <thead className="bg-zinc-50">
          <tr>
            <th scope="col" className={thClass}>
              Rank
            </th>
            <th scope="col" className={thClass}>
              Photographer
            </th>
            <th scope="col" className={thClass}>
              Points (sample)
            </th>
            <th scope="col" className={thClass}>
              Published drops
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {board.entries.map((entry) => (
            <tr key={entry.rank}>
              <td className={tdClass}>{entry.rank}</td>
              <td className={tdClass}>{entry.displayName}</td>
              <td className={tdClass}>{entry.points}</td>
              <td className={tdClass}>{entry.publishedDrops}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
