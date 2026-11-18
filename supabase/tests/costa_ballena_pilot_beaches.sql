-- HERO-66: Costa Ballena pilot beaches (carried forward from PR #27).
-- Synthetic data only, rolled back. Checks the pilot rows, that seed beaches
-- keep their ids and Pacific zone, and that public capture-date searches use
-- beach-local midnight: 06:00Z for Costa Rica (UTC-6, no DST) and 08:00Z for
-- the non-pilot control (Rincon, PST in November 2026).
create extension if not exists pgcrypto;

begin;

do $$
declare
  photographer uuid := gen_random_uuid();
  dominical_id uuid;
  rincon_id uuid;
  before_midnight uuid := gen_random_uuid();
  at_midnight uuid := gen_random_uuid();
  control_row uuid := gen_random_uuid();
  wrong uuid;
  n integer;
  ids uuid[];
  raised boolean;
begin
  -- Pilot rows exist with stable ids, the Costa Rica zone and public status.
  select count(*) into n
  from public.beaches
  where (id, slug) in (
      ('22222222-2222-4222-8222-222222222201'::uuid, 'playa-hermosa-osa'),
      ('22222222-2222-4222-8222-222222222202'::uuid, 'playa-chaman'),
      ('22222222-2222-4222-8222-222222222203'::uuid, 'dominical'))
    and country = 'Costa Rica'
    and timezone = 'America/Costa_Rica'
    and status = 'active'
    and is_public;
  if n <> 3 then
    raise exception 'TEST: expected 3 Costa Ballena pilot beaches, found %', n;
  end if;

  -- Existing seed beaches keep their ids and zone (no rewrite by the migration).
  select count(*) into n
  from public.beaches
  where id::text like '11111111-1111-1111-1111-1111111111%'
    and timezone = 'America/Los_Angeles';
  if n <> 6 then
    raise exception 'TEST: expected 6 seed beaches unchanged in America/Los_Angeles, found %', n;
  end if;

  select id into dominical_id from public.beaches where slug = 'dominical';
  select id into rincon_id from public.beaches where slug = 'rincon';
  if rincon_id is null then
    raise exception 'TEST: seed beach rincon required for non-pilot control';
  end if;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values (
    photographer, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'hero66-photographer@example.test', crypt('not-used', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"Hero66 Photographer"}'::jsonb, now(), now()
  );
  insert into public.user_roles (user_id, role)
  values (photographer, 'photographer') on conflict do nothing;

  -- 23:59:59 at Dominical on Nov 3 is 05:59:59Z on Nov 4: accepted as Nov 3.
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at,
    declared_byte_size, content_type
  ) values (
    before_midnight, photographer, dominical_id, 'photo', 'media-public',
    photographer::text || '/2026/hero66-dominical-2359.jpg',
    'public', 'approved', 'ready', date '2026-11-03', timestamptz '2026-11-04 05:59:59+00',
    128, 'image/jpeg'
  );

  -- The same instant cannot be filed under Nov 4 at Dominical (UTC date would allow it).
  raised := false;
  begin
    wrong := gen_random_uuid();
    insert into public.media_assets (
      id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date, capture_taken_at,
      declared_byte_size, content_type
    ) values (
      wrong, photographer, dominical_id, 'photo', 'media-public',
      photographer::text || '/2026/hero66-dominical-wrong.jpg',
      'public', 'approved', 'ready', date '2026-11-04', timestamptz '2026-11-04 05:59:59+00',
      128, 'image/jpeg'
    );
  exception when others then
    if sqlerrm <> 'capture time must fall on the beach-local capture date' then
      raise;
    end if;
    raised := true;
  end;
  if not raised then
    raise exception 'TEST: Dominical 05:59:59Z must not be accepted as 2026-11-04';
  end if;

  -- Local midnight at Dominical: 06:00Z on Nov 4 is Nov 4.
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at,
    declared_byte_size, content_type
  ) values (
    at_midnight, photographer, dominical_id, 'photo', 'media-public',
    photographer::text || '/2026/hero66-dominical-0000.jpg',
    'public', 'approved', 'ready', date '2026-11-04', timestamptz '2026-11-04 06:00:00+00',
    128, 'image/jpeg'
  );

  -- Non-pilot control: 06:00Z on Nov 4 is still 22:00 on Nov 3 at Rincon.
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at,
    declared_byte_size, content_type
  ) values (
    control_row, photographer, rincon_id, 'photo', 'media-public',
    photographer::text || '/2026/hero66-rincon-control.jpg',
    'public', 'approved', 'ready', date '2026-11-03', timestamptz '2026-11-04 06:00:00+00',
    128, 'image/jpeg'
  );

  raised := false;
  begin
    insert into public.media_assets (
      id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date, capture_taken_at,
      declared_byte_size, content_type
    ) values (
      gen_random_uuid(), photographer, rincon_id, 'photo', 'media-public',
      photographer::text || '/2026/hero66-rincon-wrong.jpg',
      'public', 'approved', 'ready', date '2026-11-04', timestamptz '2026-11-04 06:00:00+00',
      128, 'image/jpeg'
    );
  exception when others then
    if sqlerrm <> 'capture time must fall on the beach-local capture date' then
      raise;
    end if;
    raised := true;
  end;
  if not raised then
    raise exception 'TEST: Rincon 06:00Z must not be accepted as 2026-11-04 (Pacific zone kept)';
  end if;

  -- Public capture-date search as an anonymous visitor (same filters as the web gallery).
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;

  select coalesce(array_agg(id order by id), '{}') into ids
  from public.media_public_gallery
  where beach_slug = 'dominical' and capture_local_date = date '2026-11-03'
    and id in (before_midnight, at_midnight, control_row);
  if ids <> array[before_midnight] then
    raise exception 'TEST: dominical 2026-11-03 search must return only the 23:59:59 row, got %', ids;
  end if;

  select coalesce(array_agg(id order by id), '{}') into ids
  from public.media_public_gallery
  where beach_slug = 'dominical' and capture_local_date = date '2026-11-04'
    and id in (before_midnight, at_midnight, control_row);
  if ids <> array[at_midnight] then
    raise exception 'TEST: dominical 2026-11-04 search must return only the midnight row, got %', ids;
  end if;

  select coalesce(array_agg(id order by id), '{}') into ids
  from public.media_public_gallery
  where beach_slug = 'rincon' and capture_local_date = date '2026-11-03'
    and id in (before_midnight, at_midnight, control_row);
  if ids <> array[control_row] then
    raise exception 'TEST: rincon 2026-11-03 search must return only the control row, got %', ids;
  end if;

  select count(*) into n
  from public.media_public_gallery
  where beach_slug = 'rincon' and capture_local_date = date '2026-11-04'
    and id in (before_midnight, at_midnight, control_row);
  if n <> 0 then
    raise exception 'TEST: rincon 2026-11-04 search must not return HERO-66 rows, got %', n;
  end if;

  -- Pilot beaches are listed publicly.
  select count(*) into n
  from public.beaches
  where slug in ('playa-hermosa-osa', 'playa-chaman', 'dominical');
  if n <> 3 then
    raise exception 'TEST: anon must see the 3 pilot beaches, saw %', n;
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.role', '', true);

  raise notice 'HERO-66 Costa Ballena pilot beach + capture-date boundary checks passed';
end;
$$;

rollback;
