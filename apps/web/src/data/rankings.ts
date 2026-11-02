/**
 * Provisional SAMPLE BeachHero ranking data until HERO-18.
 * SurfHero live standings use `@/lib/surfhero/rankings` + public Supabase views.
 * Names are fictional. Only aggregate public fields exist here.
 */

export const RANKINGS_SAMPLE_NOTICE =
  "Sample data for layout only. Names are fictional and nothing here reflects real surfers, photographers, or sessions.";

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
