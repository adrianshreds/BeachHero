-- HERO-66: Costa Ballena (Costa Rica) pilot beaches, carried forward from PR #27.
-- Data only and idempotent on slug: existing rows (including any manual edits)
-- are never overwritten, and no other beach, timezone, RLS policy or function
-- is touched. Costa Rica has no daylight saving, so beach-local midnight is
-- always 06:00Z. A migration (not seed.sql) so hosted databases get the rows.

insert into public.beaches (
  id,
  slug,
  name,
  region,
  country,
  timezone,
  status,
  summary,
  highlights,
  is_public
)
values
  (
    '22222222-2222-4222-8222-222222222201',
    'playa-hermosa-osa',
    'Playa Hermosa',
    'Costa Ballena, Puntarenas',
    'Costa Rica',
    'America/Costa_Rica',
    'active',
    'Beach break south of Dominical.',
    array['Beach break', 'South Pacific coast'],
    true
  ),
  (
    '22222222-2222-4222-8222-222222222202',
    'playa-chaman',
    'Playa Chaman',
    'Uvita, Costa Ballena',
    'Costa Rica',
    'America/Costa_Rica',
    'active',
    'Beach break inside Marino Ballena National Park, near Punta Uvita.',
    array['Beach break', 'Near Punta Uvita'],
    true
  ),
  (
    '22222222-2222-4222-8222-222222222203',
    'dominical',
    'Dominical',
    'Costa Ballena, Puntarenas',
    'Costa Rica',
    'America/Costa_Rica',
    'active',
    'Long beach break fronting Dominical town; strong currents.',
    array['Beach break', 'Strong currents'],
    true
  )
on conflict (slug) do nothing;
