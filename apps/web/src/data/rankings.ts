/**
 * Provisional SAMPLE ranking data for HERO-7 shells.
 * Replace with public-safe Supabase views in HERO-14 (SurfHero) / HERO-18
 * (BeachHero). All names are fictional. Only aggregate public fields exist
 * here: no session times, locations, or private visit evidence.
 */

import type { Beach } from "@/data/beaches";

export const RANKINGS_SAMPLE_NOTICE =
  "Sample data for layout only. Names are fictional and nothing here reflects real surfers, photographers, or sessions.";

export type SurfHeroEntry = {
  rank: number;
  displayName: string;
  /** Aggregate approved hours for the month (sample value). */
  approvedHours: number;
};

export type SurfHeroBoard = {
  beachSlug: string;
  beachName: string;
  periodLabel: string;
  entries: readonly SurfHeroEntry[];
};

export type BeachHeroEntry = {
  rank: number;
  displayName: string;
  /** Aggregate photographer points for the month (sample value). */
  points: number;
  publishedDrops: number;
};

export type BeachHeroBoard = {
  periodLabel: string;
  entries: readonly BeachHeroEntry[];
};

const SAMPLE_PERIOD = "Sample month";

const SURFHERO_ENTRIES: Record<string, readonly SurfHeroEntry[]> = {
  rincon: [
    { rank: 1, displayName: "Sample Surfer A", approvedHours: 18 },
    { rank: 2, displayName: "Sample Surfer B", approvedHours: 14 },
    { rank: 3, displayName: "Sample Surfer C", approvedHours: 11 },
  ],
  trestles: [
    { rank: 1, displayName: "Sample Surfer D", approvedHours: 16 },
    { rank: 2, displayName: "Sample Surfer E", approvedHours: 9 },
  ],
};

/** Beaches are injected so this module stays dependency-free for smoke tests. */
export function getSurfHeroBoards(beaches: readonly Beach[]): SurfHeroBoard[] {
  return beaches
    .filter((beach) => beach.status === "active")
    .map((beach) => ({
      beachSlug: beach.slug,
      beachName: beach.name,
      periodLabel: SAMPLE_PERIOD,
      entries: SURFHERO_ENTRIES[beach.slug] ?? [],
    }));
}

export function getBeachHeroBoard(): BeachHeroBoard {
  return {
    periodLabel: SAMPLE_PERIOD,
    entries: [
      {
        rank: 1,
        displayName: "Sample Photographer A",
        points: 120,
        publishedDrops: 6,
      },
      {
        rank: 2,
        displayName: "Sample Photographer B",
        points: 85,
        publishedDrops: 4,
      },
      {
        rank: 3,
        displayName: "Sample Photographer C",
        points: 40,
        publishedDrops: 2,
      },
    ],
  };
}
