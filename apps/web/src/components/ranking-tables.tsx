import { StatePanel } from "@/components/state-panel";
import { formatApprovedHours } from "@/lib/surfhero/format";
import type {
  BeachHeroRankingEntry,
  BeachHeroWinner,
} from "@/lib/beachhero/rankings";
import type {
  SurfHeroRankingEntry,
  SurfHeroWinner,
} from "@/lib/surfhero/rankings";

const thClass =
  "px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-zinc-500";
const tdClass = "px-4 py-3 text-sm text-zinc-800";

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
          {entries.map((entry) => (
            <tr key={`${entry.sortKey}-${entry.displayName}`}>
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
          {winners.map((winner) => (
            <tr key={`${winner.monthStart}-${winner.sortKey}-${winner.displayName}`}>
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

export function BeachHeroLeaderboardTable({
  periodLabel,
  entries,
  source,
}: {
  periodLabel: string;
  entries: readonly BeachHeroRankingEntry[];
  source: "live" | "archive";
}) {
  if (entries.length === 0) {
    return (
      <StatePanel
        variant="empty"
        title="No ranked photographers yet"
        description={
          source === "archive"
            ? "This archived month has no verified BeachHero connections."
            : "Rankings appear once photographers earn verified surfer connections for this month."
        }
      />
    );
  }

  return (
    <div className="overflow-x-auto border border-zinc-200 bg-white">
      <table className="min-w-full divide-y divide-zinc-200">
        <caption className="sr-only">
          BeachHero photographer ranking, {periodLabel}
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
              Connection points
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {entries.map((entry) => (
            <tr key={`${entry.sortKey}-${entry.displayName}`}>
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
                {entry.connectionPoints}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BeachHeroWinnersArchive({
  winners,
}: {
  winners: readonly BeachHeroWinner[];
}) {
  if (winners.length === 0) {
    return (
      <StatePanel
        variant="empty"
        title="No archived winners yet"
        description="Previous monthly winners appear after a moderator closes that calendar month."
      />
    );
  }

  return (
    <div className="overflow-x-auto border border-zinc-200 bg-white">
      <table className="min-w-full divide-y divide-zinc-200">
        <caption className="sr-only">
          Archived BeachHero monthly winners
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
              Connection points
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {winners.map((winner) => (
            <tr
              key={`${winner.monthStart}-${winner.sortKey}-${winner.displayName}`}
            >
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
                {winner.connectionPoints}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
