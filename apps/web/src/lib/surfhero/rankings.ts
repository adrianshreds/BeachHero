import { createClient } from "@/lib/supabase/server";
import {
  formatMonthLabel,
  parseMonthParam,
} from "@/lib/surfhero/format";

export type SurfHeroRankingEntry = {
  rank: number;
  displayName: string;
  eligibleMinutes: number;
  tiedWithPrevious: boolean;
};

export type SurfHeroWinner = {
  monthStart: string;
  displayName: string;
  eligibleMinutes: number;
  tiedWithPrevious: boolean;
  closedAt: string;
};

export type SurfHeroBeachOption = {
  id: string;
  slug: string;
  name: string;
  timezone: string;
};

export type SurfHeroBoardResult =
  | {
      ok: true;
      beach: SurfHeroBeachOption;
      monthStart: string;
      periodLabel: string;
      archived: boolean;
      entries: SurfHeroRankingEntry[];
      winners: SurfHeroWinner[];
      source: "live" | "archive";
    }
  | {
      ok: false;
      message: string;
      beaches: SurfHeroBeachOption[];
    };

export {
  formatApprovedHours,
  formatMonthLabel,
  parseMonthParam,
  shiftMonth,
} from "@/lib/surfhero/format";

export async function listPublicRankingBeaches(): Promise<
  | { ok: true; beaches: SurfHeroBeachOption[] }
  | { ok: false; beaches: []; message: string }
> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("beaches")
      .select("id, slug, name, timezone")
      .eq("is_public", true)
      .eq("status", "active")
      .order("name");

    if (error) {
      return {
        ok: false,
        beaches: [],
        message: "Beach directory is temporarily unavailable.",
      };
    }

    return { ok: true, beaches: data ?? [] };
  } catch {
    return {
      ok: false,
      beaches: [],
      message: "Beach directory could not be loaded.",
    };
  }
}

export async function getSurfHeroBoard(options: {
  beachSlug?: string;
  month?: string;
}): Promise<SurfHeroBoardResult> {
  const beachesResult = await listPublicRankingBeaches();
  if (!beachesResult.ok) {
    return {
      ok: false,
      message: beachesResult.message,
      beaches: [],
    };
  }

  const beaches = beachesResult.beaches;
  if (beaches.length === 0) {
    return {
      ok: false,
      message: "No public beaches are configured yet.",
      beaches: [],
    };
  }

  const beach =
    beaches.find((b) => b.slug === options.beachSlug) ?? beaches[0]!;
  const monthStart = parseMonthParam(options.month, beach.timezone);

  try {
    const supabase = await createClient();

    const closure = await supabase
      .from("surfhero_month_closures")
      .select("closed_at")
      .eq("beach_id", beach.id)
      .eq("month_start", monthStart)
      .maybeSingle();

    const archived = Boolean(closure.data?.closed_at);

    if (archived) {
      const archive = await supabase
        .from("surfhero_public_archives")
        .select(
          "rank, display_name, eligible_minutes, tied_with_previous, closed_at",
        )
        .eq("beach_slug", beach.slug)
        .eq("month_start", monthStart)
        .order("rank", { ascending: true })
        .order("display_name", { ascending: true });

      if (archive.error) {
        return {
          ok: false,
          message: "Archived rankings could not be loaded.",
          beaches,
        };
      }

      const winners = await supabase
        .from("surfhero_public_winners")
        .select(
          "month_start, display_name, eligible_minutes, tied_with_previous, closed_at",
        )
        .eq("beach_slug", beach.slug)
        .order("month_start", { ascending: false })
        .limit(24);

      return {
        ok: true,
        beach,
        monthStart,
        periodLabel: formatMonthLabel(monthStart, beach.timezone),
        archived: true,
        source: "archive",
        entries: (archive.data ?? []).map((row) => ({
          rank: row.rank,
          displayName: row.display_name,
          eligibleMinutes: row.eligible_minutes,
          tiedWithPrevious: row.tied_with_previous,
        })),
        winners: (winners.data ?? []).map((row) => ({
          monthStart: row.month_start,
          displayName: row.display_name,
          eligibleMinutes: row.eligible_minutes,
          tiedWithPrevious: row.tied_with_previous,
          closedAt: row.closed_at,
        })),
      };
    }

    const live = await supabase
      .from("surfhero_public_rankings")
      .select(
        "rank, display_name, eligible_minutes, tied_with_previous, month_archived",
      )
      .eq("beach_slug", beach.slug)
      .eq("month_start", monthStart)
      .order("rank", { ascending: true })
      .order("display_name", { ascending: true });

    if (live.error) {
      return {
        ok: false,
        message: "Live rankings could not be loaded.",
        beaches,
      };
    }

    const winners = await supabase
      .from("surfhero_public_winners")
      .select(
        "month_start, display_name, eligible_minutes, tied_with_previous, closed_at",
      )
      .eq("beach_slug", beach.slug)
      .order("month_start", { ascending: false })
      .limit(24);

    return {
      ok: true,
      beach,
      monthStart,
      periodLabel: formatMonthLabel(monthStart, beach.timezone),
      archived: false,
      source: "live",
      entries: (live.data ?? []).map((row) => ({
        rank: row.rank,
        displayName: row.display_name,
        eligibleMinutes: row.eligible_minutes,
        tiedWithPrevious: row.tied_with_previous,
      })),
      winners: (winners.data ?? []).map((row) => ({
        monthStart: row.month_start,
        displayName: row.display_name,
        eligibleMinutes: row.eligible_minutes,
        tiedWithPrevious: row.tied_with_previous,
        closedAt: row.closed_at,
      })),
    };
  } catch {
    return {
      ok: false,
      message: "Rankings could not be loaded right now.",
      beaches,
    };
  }
}
