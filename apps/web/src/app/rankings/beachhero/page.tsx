import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import {
  BeachHeroLeaderboardTable,
  BeachHeroWinnersArchive,
} from "@/components/ranking-tables";
import { StatePanel } from "@/components/state-panel";
import {
  getBeachHeroBoard,
  shiftMonth,
} from "@/lib/beachhero/rankings";

export const metadata: Metadata = {
  title: "BeachHero rankings",
  description:
    "Monthly BeachHero photographer rankings from independently verified surfer connections.",
};

type SearchParams = Promise<{
  month?: string | string[];
}>;

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export default async function BeachHeroRankingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const month = first(params.month);
  const board = await getBeachHeroBoard({ month });

  if (!board.ok) {
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow="BeachHero · photographers"
          title="BeachHero rankings"
          description="Monthly standings from independently verified surfer connections."
        />
        <StatePanel
          variant="error"
          title="Rankings unavailable"
          description={board.message}
        />
      </div>
    );
  }

  const prevMonth = shiftMonth(board.monthStart, -1);
  const nextMonth = shiftMonth(board.monthStart, 1);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="BeachHero · photographers"
        title="BeachHero rankings"
        description={
          <>
            Monthly photographer standings from independently verified surfer
            connections. Public aggregates only — never surfer identities,
            beaches per connection, claim notes, or private media.
          </>
        }
      />

      <p className="border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm leading-6 text-zinc-700">
        One point per unique surfer × photographer × beach × capture day.
        Extra photos of the same surfer on the same beach and day do not add
        points. Months follow the capture local date&apos;s calendar month.
        Live standings update when verifications change; archived months stay
        frozen after a moderator closes them.
      </p>

      <form
        method="get"
        className="flex flex-wrap items-end gap-4 border border-zinc-200 bg-white px-4 py-4"
      >
        <label className="flex min-w-[10rem] flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-700">Month</span>
          <input
            type="month"
            name="month"
            defaultValue={board.monthStart.slice(0, 7)}
            className="border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900"
          />
        </label>
        <button
          type="submit"
          className="border border-zinc-900 bg-zinc-900 px-4 py-2 text-sm font-medium text-white"
        >
          Update
        </button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900">
            {board.periodLabel}
          </h2>
          <p className="text-sm text-zinc-500">
            {board.archived ? "Archived snapshot" : "Live standings"}
          </p>
        </div>
        <div className="flex flex-wrap gap-3 text-sm">
          <Link
            href={`/rankings/beachhero?month=${prevMonth.slice(0, 7)}`}
            className="underline underline-offset-2"
          >
            Previous month
          </Link>
          <Link
            href={`/rankings/beachhero?month=${nextMonth.slice(0, 7)}`}
            className="underline underline-offset-2"
          >
            Next month
          </Link>
        </div>
      </div>

      <BeachHeroLeaderboardTable
        periodLabel={board.periodLabel}
        entries={board.entries}
        source={board.source}
      />

      <section className="space-y-3" aria-labelledby="beachhero-winners">
        <h2
          id="beachhero-winners"
          className="text-lg font-semibold text-zinc-900"
        >
          Previous winners
        </h2>
        <p className="text-sm text-zinc-500">
          Frozen monthly archives. Empty until months are closed.
        </p>
        <BeachHeroWinnersArchive winners={board.winners} />
      </section>
    </div>
  );
}
