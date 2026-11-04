import { createClient } from "@/lib/supabase/server";
import {
  OWN_BEACHHERO_POINTS_LIMIT,
  selectOwnActiveBeachHeroPoints,
} from "@/lib/beachhero/own-points";
import {
  formatMonthLabel,
  parseMonthParam,
} from "@/lib/surfhero/format";

export {
  OWN_BEACHHERO_POINTS_LIMIT,
  selectOwnActiveBeachHeroPoints,
} from "@/lib/beachhero/own-points";

export type BeachHeroRankingEntry = {
  rank: number;
  displayName: string;
  connectionPoints: number;
  tiedWithPrevious: boolean;
  sortKey: number;
};

export type BeachHeroWinner = {
  monthStart: string;
  displayName: string;
  connectionPoints: number;
  tiedWithPrevious: boolean;
  closedAt: string;
  sortKey: number;
};

export type BeachHeroOwnPoint = {
  id: string;
  beachName: string;
  beachSlug: string;
  captureLocalDate: string;
  monthStart: string;
  points: number;
  status: string;
  createdAt: string;
};

export type BeachHeroBoardResult =
  | {
      ok: true;
      monthStart: string;
      periodLabel: string;
      archived: boolean;
      entries: BeachHeroRankingEntry[];
      winners: BeachHeroWinner[];
      source: "live" | "archive";
    }
  | {
      ok: false;
      message: string;
    };

export {
  formatMonthLabel,
  parseMonthParam,
  shiftMonth,
} from "@/lib/surfhero/format";

/** Default month timezone for the global BeachHero board (capture dates are already local). */
export const BEACHHERO_BOARD_TIMEZONE = "UTC";

function mapEntries(
  rows: Array<{
    rank: number;
    display_name: string;
    connection_points: number;
    tied_with_previous: boolean | null;
    sort_key: number;
  }>,
): BeachHeroRankingEntry[] {
  return [...rows]
    .sort((a, b) => a.sort_key - b.sort_key)
    .map((row) => ({
      rank: row.rank,
      displayName: row.display_name,
      connectionPoints: row.connection_points,
      tiedWithPrevious: Boolean(row.tied_with_previous),
      sortKey: row.sort_key,
    }));
}

function mapWinners(
  rows: Array<{
    month_start: string;
    display_name: string;
    connection_points: number;
    tied_with_previous: boolean | null;
    closed_at: string;
    sort_key: number;
  }>,
): BeachHeroWinner[] {
  return [...rows]
    .sort((a, b) => {
      if (a.month_start === b.month_start) return a.sort_key - b.sort_key;
      return a.month_start < b.month_start ? 1 : -1;
    })
    .map((row) => ({
      monthStart: row.month_start,
      displayName: row.display_name,
      connectionPoints: row.connection_points,
      tiedWithPrevious: Boolean(row.tied_with_previous),
      closedAt: row.closed_at,
      sortKey: row.sort_key,
    }));
}

export async function getBeachHeroBoard(options: {
  month?: string;
}): Promise<BeachHeroBoardResult> {
  const monthStart = parseMonthParam(options.month, BEACHHERO_BOARD_TIMEZONE);

  try {
    const supabase = await createClient();

    const closure = await supabase
      .from("beachhero_public_month_closures")
      .select("closed_at")
      .eq("month_start", monthStart)
      .maybeSingle();

    if (closure.error) {
      return {
        ok: false,
        message: "Month archive status could not be loaded.",
      };
    }

    const archived = Boolean(closure.data?.closed_at);

    const winnersQuery = supabase
      .from("beachhero_public_winners")
      .select(
        "month_start, display_name, connection_points, tied_with_previous, closed_at, sort_key",
      )
      .order("month_start", { ascending: false })
      .order("sort_key", { ascending: true })
      .limit(24);

    if (archived) {
      const archive = await supabase
        .from("beachhero_public_archives")
        .select(
          "rank, display_name, connection_points, tied_with_previous, closed_at, sort_key",
        )
        .eq("month_start", monthStart)
        .order("sort_key", { ascending: true });

      if (archive.error) {
        return {
          ok: false,
          message: "Archived rankings could not be loaded.",
        };
      }

      const winners = await winnersQuery;
      if (winners.error) {
        return {
          ok: false,
          message: "Previous winners could not be loaded.",
        };
      }

      return {
        ok: true,
        monthStart,
        periodLabel: formatMonthLabel(monthStart, BEACHHERO_BOARD_TIMEZONE),
        archived: true,
        source: "archive",
        entries: mapEntries(archive.data ?? []),
        winners: mapWinners(winners.data ?? []),
      };
    }

    const live = await supabase
      .from("beachhero_public_rankings")
      .select(
        "rank, display_name, connection_points, tied_with_previous, month_archived, sort_key",
      )
      .eq("month_start", monthStart)
      .order("sort_key", { ascending: true });

    if (live.error) {
      return {
        ok: false,
        message: "Live rankings could not be loaded.",
      };
    }

    const winners = await winnersQuery;
    if (winners.error) {
      return {
        ok: false,
        message: "Previous winners could not be loaded.",
      };
    }

    return {
      ok: true,
      monthStart,
      periodLabel: formatMonthLabel(monthStart, BEACHHERO_BOARD_TIMEZONE),
      archived: false,
      source: "live",
      entries: mapEntries(live.data ?? []),
      winners: mapWinners(winners.data ?? []),
    };
  } catch {
    return {
      ok: false,
      message: "Rankings could not be loaded right now.",
    };
  }
}

/** RLS-safe photographer own ledger rows (beach/date/status only). */
export async function getOwnBeachHeroPoints(): Promise<
  | { ok: true; points: BeachHeroOwnPoint[] }
  | { ok: false; message: string }
> {
  try {
    const supabase = await createClient();
    // Filter status=active before limit so 24+ newer reversed rows cannot hide
    // older active awards (studio previously limited all statuses then filtered).
    const { data, error } = await supabase
      .from("beachhero_own_connection_points")
      .select(
        "id, beach_name, beach_slug, capture_local_date, month_start, points, status, created_at",
      )
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(OWN_BEACHHERO_POINTS_LIMIT);

    if (error) {
      return {
        ok: false,
        message: "Your BeachHero points could not be loaded.",
      };
    }

    return {
      ok: true,
      points: selectOwnActiveBeachHeroPoints(data ?? []).map((row) => ({
        id: row.id,
        beachName: row.beach_name,
        beachSlug: row.beach_slug,
        captureLocalDate: row.capture_local_date,
        monthStart: row.month_start,
        points: row.points,
        status: row.status,
        createdAt: row.created_at,
      })),
    };
  } catch {
    return {
      ok: false,
      message: "Your BeachHero points could not be loaded.",
    };
  }
}
