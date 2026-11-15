// Preserve temporary type/pure-format compatibility, not an active scoring API.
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

export const BEACHHERO_BOARD_TIMEZONE = "UTC";

/** Claim-derived standings, including archives, are unavailable to the active app. */
export async function getBeachHeroBoard(options: {
  month?: string;
}): Promise<BeachHeroBoardResult> {
  void options;
  return { ok: false, message: "BeachHero rankings are unavailable. Claim-derived scoring has been retired." };
}

export async function getOwnBeachHeroPoints(): Promise<
  | { ok: true; points: BeachHeroOwnPoint[] }
  | { ok: false; message: string }
> {
  return { ok: false, message: "BeachHero points are unavailable. Claim-derived scoring has been retired." };
}
