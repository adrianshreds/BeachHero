-- Costa Ballena (Costa Rica) pilot beaches for the web MVP.
-- Idempotent on slug. Does not alter California seed fixtures.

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
