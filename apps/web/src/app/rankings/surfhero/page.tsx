import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import {
  SurfHeroLeaderboardTable,
  SurfHeroWinnersArchive,
} from "@/components/ranking-tables";
import { StatePanel } from "@/components/state-panel";
import { shiftMonth } from "@/lib/surfhero/format";
import {
  getSurfHeroBoard,
  listPublicRankingBeaches,
} from "@/lib/surfhero/rankings";

export const metadata: Metadata = {
  title: "SurfHero rankings",
  description:
    "Per-beach monthly SurfHero surfer rankings from moderator-approved eligible hours.",
};

type SearchParams = Promise<{
  beach?: string | string[];
  month?: string | string[];
}>;

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export default async function SurfHeroRankingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const beachSlug = first(params.beach);
  const month = first(params.month);

  const beachesResult = await listPublicRankingBeaches();
  const board = await getSurfHeroBoard({ beachSlug, month });

  if (!board.ok) {
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow="SurfHero · surfers"
          title="SurfHero rankings"
          description="Per-beach monthly standings based on approved eligible hours."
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
  const beaches = beachesResult.ok ? beachesResult.beaches : board.beach
    ? [board.beach]
    : [];

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="SurfHero · surfers"
        title="SurfHero rankings"
        description={
          <>
            Per-beach monthly standings from moderator-approved eligible surfing
            hours. Only public aggregates are shown — never session times,
            notes, GPS, or moderation evidence.
          </>
        }
      />

      <p className="border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm leading-6 text-zinc-700">
        Hours use each beach&apos;s local calendar month. Live standings update
        when eligibility changes. Archived months stay frozen after a moderator
        closes them; later corrections update live totals only.
      </p>

      <form
        method="get"
        className="flex flex-wrap items-end gap-4 border border-zinc-200 bg-white px-4 py-4"
      >
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-sm">
          <span className="font-medium text-zinc-700">Beach</span>
          <select
            name="beach"
            defaultValue={board.beach.slug}
            className="border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900"
          >
            {beaches.map((beach) => (
              <option key={beach.id} value={beach.slug}>
                {beach.name}
              </option>
            ))}
          </select>
        </label>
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
            {board.beach.name}
          </h2>
          <p className="text-sm text-zinc-500">
            {board.periodLabel}
            {board.archived ? " · archived snapshot" : " · live standings"}
          </p>
        </div>
        <div className="flex flex-wrap gap-3 text-sm">
          <Link
            href={`/rankings/surfhero?beach=${board.beach.slug}&month=${prevMonth.slice(0, 7)}`}
            className="underline underline-offset-2"
          >
            Previous month
          </Link>
          <Link
            href={`/rankings/surfhero?beach=${board.beach.slug}&month=${nextMonth.slice(0, 7)}`}
            className="underline underline-offset-2"
          >
            Next month
          </Link>
        </div>
      </div>

      <SurfHeroLeaderboardTable
        beachName={board.beach.name}
        periodLabel={board.periodLabel}
        entries={board.entries}
        source={board.source}
      />

      <section className="space-y-3" aria-labelledby="surfhero-winners">
        <h2
          id="surfhero-winners"
          className="text-lg font-semibold text-zinc-900"
        >
          Previous winners
        </h2>
        <p className="text-sm text-zinc-500">
          Frozen archives for {board.beach.name}. Empty until months are closed.
        </p>
        <SurfHeroWinnersArchive
          beachName={board.beach.name}
          winners={board.winners}
        />
      </section>
    </div>
  );
}
