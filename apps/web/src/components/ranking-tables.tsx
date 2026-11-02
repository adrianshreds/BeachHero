import { StatePanel } from "@/components/state-panel";
import type { BeachHeroBoard } from "@/data/rankings";
import { formatApprovedHours } from "@/lib/surfhero/format";
import type {
  SurfHeroRankingEntry,
  SurfHeroWinner,
} from "@/lib/surfhero/rankings";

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

export function SurfHeroLeaderboardTable({
  beachName,
  periodLabel,
  entries,
  source,
}: {
  beachName: string;
  periodLabel: string;
  entries: readonly SurfHeroRankingEntry[];
  source: "live" | "archive";
}) {
  if (entries.length === 0) {
    return (
      <StatePanel
        variant="empty"
        title={`No ranked surfers at ${beachName} yet`}
        description={
          source === "archive"
            ? "This archived month has no eligible SurfHero hours."
            : "Rankings appear once moderator-approved eligible hours exist for this beach and month."
        }
      />
    );
  }

  return (
    <div className="overflow-x-auto border border-zinc-200 bg-white">
      <table className="min-w-full divide-y divide-zinc-200">
        <caption className="sr-only">
          SurfHero ranking for {beachName}, {periodLabel}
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
              Approved hours
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {entries.map((entry, index) => (
            <tr key={`${entry.rank}-${entry.displayName}-${index}`}>
              <td className={tdClass}>
                <span className="tabular-nums">{entry.rank}</span>
                {entry.tiedWithPrevious ? (
                  <span className="ml-2 text-xs font-medium uppercase tracking-wide text-zinc-500">
                    Tie
                  </span>
                ) : null}
              </td>
              <td className={tdClass}>{entry.displayName}</td>
              <td className={`${tdClass} tabular-nums`}>
                {formatApprovedHours(entry.eligibleMinutes)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SurfHeroWinnersArchive({
  beachName,
  winners,
}: {
  beachName: string;
  winners: readonly SurfHeroWinner[];
}) {
  if (winners.length === 0) {
    return (
      <StatePanel
        variant="empty"
        title={`No archived winners for ${beachName}`}
        description="Previous monthly winners appear after a moderator closes that beach-local month."
      />
    );
  }

  return (
    <div className="overflow-x-auto border border-zinc-200 bg-white">
      <table className="min-w-full divide-y divide-zinc-200">
        <caption className="sr-only">
          Archived SurfHero monthly winners for {beachName}
        </caption>
        <thead className="bg-zinc-50">
          <tr>
            <th scope="col" className={thClass}>
              Month
            </th>
            <th scope="col" className={thClass}>
              Winner
            </th>
            <th scope="col" className={thClass}>
              Approved hours
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {winners.map((winner, index) => (
            <tr key={`${winner.monthStart}-${winner.displayName}-${index}`}>
              <td className={tdClass}>{winner.monthStart.slice(0, 7)}</td>
              <td className={tdClass}>
                {winner.displayName}
                {winner.tiedWithPrevious ? (
                  <span className="ml-2 text-xs font-medium uppercase tracking-wide text-zinc-500">
                    Co-winner
                  </span>
                ) : null}
              </td>
              <td className={`${tdClass} tabular-nums`}>
                {formatApprovedHours(winner.eligibleMinutes)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
