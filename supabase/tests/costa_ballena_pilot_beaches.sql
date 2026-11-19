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

-- HERO-45 regression: pilot slugs that already exist with non-canonical rows.
-- `on conflict (slug) do nothing` keeps them as they are. Synthetic rows only,
-- still inside the rolled-back transaction above. Simulates:
--   * playa-chaman already present under its own id and hidden by a moderator;
--   * playa-hermosa-osa already present and public, but in the wrong zone
--     (America/Los_Angeles instead of America/Costa_Rica).
-- Then re-applies the real migration and records what anonymous visitors see.
do $$
declare
  hidden_beach constant uuid := '45454545-4545-4545-8545-454545450001';
  hidden_media constant uuid := '45454545-4545-4545-8545-454545450011';
  owner_id constant uuid := '45454545-4545-4545-8545-454545450021';
begin
  delete from public.beaches where slug = 'playa-chaman';
  insert into public.beaches (
    id, slug, name, region, country, timezone, status, summary, highlights, is_public
  ) values (
    hidden_beach, 'playa-chaman', 'Playa Chaman (pre-existing)', 'Uvita, Costa Ballena',
    'Costa Rica', 'America/Costa_Rica', 'active', 'Pre-existing synthetic row.',
    array['Synthetic'], true
  );

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values (
    owner_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'hero45-pilot-owner@example.test', crypt('not-used', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"Hero45 Pilot Owner"}'::jsonb, now(), now()
  );
  insert into public.user_roles (user_id, role)
  values (owner_id, 'photographer') on conflict do nothing;

  -- Published while the beach was public; the moderator hides the beach after.
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at,
    declared_byte_size, content_type
  ) values (
    hidden_media, owner_id, hidden_beach, 'photo', 'media-public',
    owner_id::text || '/2026/hero45-chaman-hidden.jpg',
    'public', 'approved', 'ready', date '2026-11-04', timestamptz '2026-11-04 06:00:00+00',
    128, 'image/jpeg'
  );
  update public.beaches set is_public = false where id = hidden_beach;

  update public.beaches set timezone = 'America/Los_Angeles'
  where slug = 'playa-hermosa-osa';
end;
$$;

\ir ../migrations/20261118100000_costa_ballena_pilot_beaches.sql

do $$
declare
  hidden_beach constant uuid := '45454545-4545-4545-8545-454545450001';
  hidden_media constant uuid := '45454545-4545-4545-8545-454545450011';
  owner_id constant uuid := '45454545-4545-4545-8545-454545450021';
  h_2359 constant uuid := '45454545-4545-4545-8545-454545450031';
  h_0000 constant uuid := '45454545-4545-4545-8545-454545450032';
  h_0800 constant uuid := '45454545-4545-4545-8545-454545450033';
  hermosa_id uuid;
  n integer;
  ids uuid[];
  raised boolean;
begin
  -- The re-applied migration kept both rows exactly and added no duplicates.
  select count(*) into n from public.beaches
  where slug in ('playa-hermosa-osa', 'playa-chaman', 'dominical');
  if n <> 3 then
    raise exception 'TEST HERO-45: expected one row per pilot slug, found %', n;
  end if;
  if exists (select 1 from public.beaches where id = '22222222-2222-4222-8222-222222222202') then
    raise exception 'TEST HERO-45: migration must not add its playa-chaman id beside the existing row';
  end if;
  select count(*) into n from public.beaches
  where id = hidden_beach and slug = 'playa-chaman' and not is_public
    and name = 'Playa Chaman (pre-existing)' and timezone = 'America/Costa_Rica';
  if n <> 1 then
    raise exception 'TEST HERO-45: hidden playa-chaman row must survive the migration unchanged and hidden';
  end if;
  select id into hermosa_id from public.beaches
  where slug = 'playa-hermosa-osa' and timezone = 'America/Los_Angeles' and is_public
    and status = 'active';
  if hermosa_id is distinct from '22222222-2222-4222-8222-222222222201'::uuid then
    raise exception 'TEST HERO-45: public playa-hermosa-osa must keep its id and its existing (wrong) zone';
  end if;

  -- The hidden beach's media keeps its own moderation decision.
  select count(*) into n from public.media_assets
  where id = hidden_media and moderation_status = 'approved' and visibility = 'public'
    and status = 'ready';
  if n <> 1 then
    raise exception 'TEST HERO-45: hidden-beach media moderation facts must be unchanged';
  end if;

  -- Wrong zone moves the boundary from 06:00Z (Costa Rica) to 08:00Z (Pacific).
  -- 05:59:59Z on Nov 4 is still Nov 3 under either zone.
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at,
    declared_byte_size, content_type
  ) values (
    h_2359, owner_id, hermosa_id, 'photo', 'media-public',
    owner_id::text || '/2026/hero45-hermosa-0559z.jpg',
    'public', 'approved', 'ready', date '2026-11-03', timestamptz '2026-11-04 05:59:59+00',
    128, 'image/jpeg'
  );

  -- Costa Rica midnight (06:00Z) cannot be filed as Nov 4 in the wrong zone.
  raised := false;
  begin
    insert into public.media_assets (
      id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date, capture_taken_at,
      declared_byte_size, content_type
    ) values (
      gen_random_uuid(), owner_id, hermosa_id, 'photo', 'media-public',
      owner_id::text || '/2026/hero45-hermosa-0600z-nov4.jpg',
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
    raise exception 'TEST HERO-45: wrong-zone playa-hermosa-osa accepted 06:00Z as Nov 4';
  end if;

  -- It is filed as Nov 3 instead (22:00 Pacific).
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at,
    declared_byte_size, content_type
  ) values (
    h_0000, owner_id, hermosa_id, 'photo', 'media-public',
    owner_id::text || '/2026/hero45-hermosa-0600z.jpg',
    'public', 'approved', 'ready', date '2026-11-03', timestamptz '2026-11-04 06:00:00+00',
    128, 'image/jpeg'
  );

  -- Pacific midnight (08:00Z, 02:00 in Costa Rica) is the first Nov 4 instant.
  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date, capture_taken_at,
    declared_byte_size, content_type
  ) values (
    h_0800, owner_id, hermosa_id, 'photo', 'media-public',
    owner_id::text || '/2026/hero45-hermosa-0800z.jpg',
    'public', 'approved', 'ready', date '2026-11-04', timestamptz '2026-11-04 08:00:00+00',
    128, 'image/jpeg'
  );

  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;

  -- Anonymous directory: the hidden pilot beach is not listed, the others are.
  select count(*) into n from public.beaches
  where slug = 'playa-chaman' or id = hidden_beach;
  if n <> 0 then
    raise exception 'TEST HERO-45: anon must not see the hidden playa-chaman row, saw %', n;
  end if;
  select count(*) into n from public.beaches
  where slug in ('playa-hermosa-osa', 'dominical');
  if n <> 2 then
    raise exception 'TEST HERO-45: anon must still see playa-hermosa-osa and dominical, saw %', n;
  end if;

  -- Anonymous search never returns media from the hidden beach.
  select count(*) into n from public.media_public_gallery
  where id = hidden_media or beach_slug = 'playa-chaman';
  if n <> 0 then
    raise exception 'TEST HERO-45: anon gallery must not return hidden-beach media, got %', n;
  end if;

  -- Actual date-search outcome at the wrong-zone beach: Costa Rica midnight
  -- shows under Nov 3, and Nov 4 starts at 02:00 Costa Rica time.
  select coalesce(array_agg(id order by id), '{}') into ids
  from public.media_public_gallery
  where beach_slug = 'playa-hermosa-osa' and capture_local_date = date '2026-11-03'
    and id in (h_2359, h_0000, h_0800);
  if ids <> array[h_2359, h_0000] then
    raise exception 'TEST HERO-45: playa-hermosa-osa Nov 3 search expected 05:59:59Z and 06:00Z rows, got %', ids;
  end if;

  select coalesce(array_agg(id order by id), '{}') into ids
  from public.media_public_gallery
  where beach_slug = 'playa-hermosa-osa' and capture_local_date = date '2026-11-04'
    and id in (h_2359, h_0000, h_0800);
  if ids <> array[h_0800] then
    raise exception 'TEST HERO-45: playa-hermosa-osa Nov 4 search expected only the 08:00Z row, got %', ids;
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.role', '', true);

  raise notice 'HERO-45 pre-existing pilot beach (hidden, wrong zone) regression checks passed';
end;
$$;

rollback;
