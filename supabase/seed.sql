-- Deterministic public beach fixtures for local/dev (no real users).
-- Safe to re-run in fresh databases after reset.

insert into public.beaches (id, slug, name, region, country, timezone, status, summary, highlights, is_public)
values
  (
    '11111111-1111-1111-1111-111111111101',
    'rincon',
    'Rincon',
    'Santa Barbara County, CA',
    'USA',
    'America/Los_Angeles',
    'active',
    'Point-break classic known for long rights. Sample spot for directory and gallery placeholders.',
    array['Point break', 'Winter swell focus', 'Photographer-friendly overlooks'],
    true
  ),
  (
    '11111111-1111-1111-1111-111111111102',
    'trestles',
    'Trestles',
    'San Clemente, CA',
    'USA',
    'America/Los_Angeles',
    'active',
    'World-class peak with multiple named sections.',
    array['High-performance peaks', 'Consistent sandbars', 'Popular contest venue'],
    true
  ),
  (
    '11111111-1111-1111-1111-111111111103',
    'malibu',
    'Malibu First Point',
    'Malibu, CA',
    'USA',
    'America/Los_Angeles',
    'active',
    'Iconic right-hand point.',
    array['Long walls', 'Crowd-managed lineup', 'Easy beach access'],
    true
  ),
  (
    '11111111-1111-1111-1111-111111111104',
    'huntington-beach',
    'Huntington Beach Pier',
    'Orange County, CA',
    'USA',
    'America/Los_Angeles',
    'active',
    'Beach-break pier setup for both sides.',
    array['Pier peaks', 'South swell windows', 'Wide sand beach'],
    true
  ),
  (
    '11111111-1111-1111-1111-111111111105',
    'steamer-lane',
    'Steamer Lane',
    'Santa Cruz, CA',
    'USA',
    'America/Los_Angeles',
    'active',
    'Cliffside reef/point with elevated photographer angles.',
    array['Cliff vantage', 'Reef sections', 'Year-round swell'],
    true
  ),
  (
    '11111111-1111-1111-1111-111111111106',
    'ocean-beach-sf',
    'Ocean Beach',
    'San Francisco, CA',
    'USA',
    'America/Los_Angeles',
    'coming_soon',
    'Powerful beach-break stretch.',
    array['Heavy beach break', 'Fog banks', 'Long shoreline'],
    true
  )
on conflict (slug) do update
set
  name = excluded.name,
  region = excluded.region,
  summary = excluded.summary,
  highlights = excluded.highlights,
  status = excluded.status,
  updated_at = now();
