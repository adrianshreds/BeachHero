/**
 * Temporary public beach catalog for HERO-2.
 * Replace with secure Supabase public views after HERO-5 RLS decisions.
 * Never include private visits, attendee lists, exact visit times, or private media.
 */

export type BeachStatus = "active" | "coming_soon";

export type Beach = {
  id: string;
  slug: string;
  name: string;
  region: string;
  country: string;
  /** IANA zone; capture dates and day boundaries are beach-local. */
  timezone: string;
  summary: string;
  highlights: string[];
  status: BeachStatus;
};

export const SAMPLE_BEACHES: readonly Beach[] = [
  // Costa Ballena pilot beaches (HERO-66, from PR #27). Must match migration
  // 20261118100000_costa_ballena_pilot_beaches.sql by slug and timezone.
  {
    id: "beach_playa-hermosa-osa",
    slug: "playa-hermosa-osa",
    name: "Playa Hermosa",
    region: "Costa Ballena, Puntarenas",
    country: "Costa Rica",
    timezone: "America/Costa_Rica",
    summary: "Beach break south of Dominical.",
    highlights: ["Beach break", "South Pacific coast"],
    status: "active",
  },
  {
    id: "beach_playa-chaman",
    slug: "playa-chaman",
    name: "Playa Chaman",
    region: "Uvita, Costa Ballena",
    country: "Costa Rica",
    timezone: "America/Costa_Rica",
    summary:
      "Beach break inside Marino Ballena National Park, near Punta Uvita.",
    highlights: ["Beach break", "Near Punta Uvita"],
    status: "active",
  },
  {
    id: "beach_dominical",
    slug: "dominical",
    name: "Dominical",
    region: "Costa Ballena, Puntarenas",
    country: "Costa Rica",
    timezone: "America/Costa_Rica",
    summary: "Long beach break fronting Dominical town; strong currents.",
    highlights: ["Beach break", "Strong currents"],
    status: "active",
  },
  {
    id: "beach_rincon",
    slug: "rincon",
    name: "Rincon",
    region: "Santa Barbara County, CA",
    country: "USA",
    timezone: "America/Los_Angeles",
    summary:
      "Point-break classic known for long rights. Sample spot for directory and gallery placeholders.",
    highlights: ["Point break", "Winter swell focus", "Photographer-friendly overlooks"],
    status: "active",
  },
  {
    id: "beach_trestles",
    slug: "trestles",
    name: "Trestles",
    region: "San Clemente, CA",
    country: "USA",
    timezone: "America/Los_Angeles",
    summary:
      "World-class peak with multiple named sections. Browse published photos and videos.",
    highlights: ["High-performance peaks", "Consistent sandbars", "Popular contest venue"],
    status: "active",
  },
  {
    id: "beach_malibu",
    slug: "malibu",
    name: "Malibu First Point",
    region: "Malibu, CA",
    country: "USA",
    timezone: "America/Los_Angeles",
    summary:
      "Iconic right-hand point. Sample beach for development routing.",
    highlights: ["Long walls", "Crowd-managed lineup", "Easy beach access"],
    status: "active",
  },
  {
    id: "beach_huntington",
    slug: "huntington-beach",
    name: "Huntington Beach Pier",
    region: "Orange County, CA",
    country: "USA",
    timezone: "America/Los_Angeles",
    summary:
      "Beach-break pier setup for both sides. Sample data only — no live attendance or private media.",
    highlights: ["Pier peaks", "South swell windows", "Wide sand beach"],
    status: "active",
  },
  {
    id: "beach_steamer",
    slug: "steamer-lane",
    name: "Steamer Lane",
    region: "Santa Cruz, CA",
    country: "USA",
    timezone: "America/Los_Angeles",
    summary:
      "Cliffside reef/point with elevated photographer angles. Browse published photos and videos.",
    highlights: ["Cliff vantage", "Reef sections", "Year-round swell"],
    status: "active",
  },
  {
    id: "beach_ocean-beach",
    slug: "ocean-beach-sf",
    name: "Ocean Beach",
    region: "San Francisco, CA",
    country: "USA",
    timezone: "America/Los_Angeles",
    summary:
      "Powerful beach-break stretch. Marked coming soon in this sample catalog for empty-state coverage.",
    highlights: ["Heavy beach break", "Fog banks", "Long shoreline"],
    status: "coming_soon",
  },
] as const;

export function getAllBeaches(): Beach[] {
  return [...SAMPLE_BEACHES];
}

export function getActiveBeaches(): Beach[] {
  return SAMPLE_BEACHES.filter((beach) => beach.status === "active");
}

export function getBeachBySlug(slug: string): Beach | undefined {
  return SAMPLE_BEACHES.find((beach) => beach.slug === slug);
}

export function getBeachSlugs(): string[] {
  return SAMPLE_BEACHES.map((beach) => beach.slug);
}
