-- Regression tests for HERO-5 follow-up review (commit 238e465 findings).
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls_followup_regressions.sql

create extension if not exists pgcrypto;

do $$
declare
  surfer_a uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
  surfer_b uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2';
  photo_p uuid := 'cccccccc-cccc-cccc-cccc-ccccccccccc3';
  mod_m uuid := 'dddddddd-dddd-dddd-dddd-ddddddddddd4';
  v_beach_id uuid;
  other_beach uuid;
  approved_media uuid := '99999999-9999-9999-9999-999999999902';
  pending_media uuid := '99999999-9999-9999-9999-999999999911';
  storage_path text;
  private_path text;
  unlisted_path text;
  v_month_start date := date_trunc('month', current_date)::date;
  cnt integer;
  leaked text;
  raised boolean;
begin
  select id into v_beach_id from public.beaches where slug = 'rincon';
  select id into other_beach from public.beaches where slug = 'trestles';
  if v_beach_id is null or other_beach is null then
    raise exception 'seed beaches missing';
  end if;

  -- Clear dependent scoring/media rows first (ledger FKs are restrict).
  delete from public.beachhero_connection_ledger
  where surfer_id in (surfer_a, surfer_b, photo_p, mod_m)
     or photographer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from public.identity_claims
  where surfer_id in (surfer_a, surfer_b, photo_p, mod_m)
     or photographer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from public.footage_candidates
  where surfer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from public.surfhero_monthly_standings
  where surfer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from public.media_assets
  where photographer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from public.referral_tokens
  where photographer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from public.surf_sessions
  where surfer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from public.footage_search_requests
  where surfer_id in (surfer_a, surfer_b, photo_p, mod_m);
  delete from auth.users where id in (surfer_a, surfer_b, photo_p, mod_m);

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'surfer-a@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Surfer A"}'::jsonb, now(), now()),
    (surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'surfer-b@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Surfer B Ranked"}'::jsonb, now(), now()),
    (photo_p, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'photo-p@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Photo P"}'::jsonb, now(), now()),
    (mod_m, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'mod-m@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Mod M"}'::jsonb, now(), now());

  insert into public.user_roles (user_id, role) values
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer'),
    (photo_p, 'photographer'),
    (mod_m, 'moderator')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (surfer_a, surfer_b, photo_p, mod_m)
    and adult_confirmed_at is null;

  update public.profiles
  set matching_opt_in = true,
      password_prompt_dismissed_at = now(),
      display_name = 'Photo P Private Flags'
  where id = photo_p;

  update public.profiles
  set matching_opt_in = true,
      password_prompt_dismissed_at = now(),
      display_name = 'Surfer B Ranked'
  where id = surfer_b;

  -- Unique paths each run (storage.objects deletes are blocked by protect trigger).
  storage_path := photo_p::text || '/2026/approved-public-' || gen_random_uuid()::text || '.jpg';
  private_path := photo_p::text || '/2026/pending-private-' || gen_random_uuid()::text || '.jpg';

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date
  ) values
    (
      approved_media, photo_p, v_beach_id, 'photo', 'media-public', storage_path,
      'public', 'approved', 'ready', current_date
    ),
    (
      pending_media, photo_p, v_beach_id, 'photo', 'media-private', private_path,
      'private', 'pending', 'uploading', current_date
    );

  -- Seed storage objects (trusted/migration context)
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values
    ('media-public', storage_path, photo_p, photo_p::text, 'v1'),
    ('media-private', private_path, photo_p, photo_p::text, 'v1');

  insert into public.surfhero_monthly_standings as s (
    beach_id, month_start, surfer_id, eligible_minutes
  ) values (
    v_beach_id, v_month_start, surfer_b, 120
  )
  on conflict (beach_id, month_start, surfer_id)
  do update set eligible_minutes = excluded.eligible_minutes;

  -- ========================================================================
  -- 1. Photographer cannot overwrite / delete approved public storage object
  -- ========================================================================
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  update storage.objects
  set metadata = '{"overwrite":true}'::jsonb
  where bucket_id = 'media-public' and name = storage_path;

  reset role;
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public'
    and name = storage_path
    and metadata ? 'overwrite';
  if cnt <> 0 then
    raise exception 'REG: photographer must not overwrite approved media-public object';
  end if;

  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  begin
    delete from storage.objects
    where bucket_id = 'media-public' and name = storage_path;
  exception when others then
    null; -- delete may error due to storage protect trigger / RLS
  end;

  reset role;
  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public' and name = storage_path;
  if cnt <> 1 then
    raise exception 'REG: photographer must not delete approved media-public object';
  end if;

  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    insert into storage.objects (bucket_id, name, owner, owner_id, version)
    values ('media-public', photo_p::text || '/2026/sneak.jpg', photo_p, photo_p::text, 'v1');
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'REG: photographer must not INSERT into media-public';
  end if;

  -- Unauthorized SELECT of private object
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-private' and name = private_path;
  if cnt <> 0 then
    raise exception 'REG: non-owner must not SELECT media-private object';
  end if;

  -- Anon cannot read unapproved public-bucket object without media_assets approval row
  reset role;
  unlisted_path := photo_p::text || '/2026/unlisted-' || gen_random_uuid()::text || '.jpg';
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-public', unlisted_path, photo_p, photo_p::text, 'v1');

  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;

  select count(*) into cnt
  from storage.objects
  where bucket_id = 'media-public' and name = unlisted_path;
  if cnt <> 0 then
    raise exception 'REG: anon must not SELECT unapproved media-public object';
  end if;

  -- ========================================================================
  -- 2. Approved media metadata is immutable for photographer
  -- ========================================================================
  reset role;
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    update public.media_assets
    set beach_id = other_beach,
        capture_local_date = current_date - 3,
        storage_path = photo_p::text || '/2026/rewritten.jpg'
    where id = approved_media;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'REG: photographer must not alter approved media provenance';
  end if;

  -- Pending private media cannot self-promote to ready without finalize RPC
  raised := false;
  begin
    update public.media_assets
    set status = 'ready'
    where id = pending_media;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'REG: photographer must not directly mark pending media ready';
  end if;

  select count(*) into cnt
  from public.media_assets
  where id = pending_media and status = 'uploading';
  if cnt <> 1 then
    raise exception 'REG: pending private media must remain uploading without finalize';
  end if;

  -- ========================================================================
  -- 3. Profile privacy + SurfHero rankings for non-photographer surfer
  -- ========================================================================
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;

  select count(*) into cnt from public.profiles where id = photo_p;
  if cnt <> 0 then
    raise exception 'REG: anon must not read raw profiles rows';
  end if;

  select count(*) into cnt from public.profiles where id = surfer_b;
  if cnt <> 0 then
    raise exception 'REG: anon must not read raw surfer profile rows';
  end if;

  begin
    execute 'select matching_opt_in::text from public.profiles_public where id = $1'
      into leaked
      using photo_p;
    raise exception 'REG: profiles_public must not expose matching_opt_in';
  exception
    when undefined_column then
      null; -- expected
    when others then
      if sqlerrm like '%matching_opt_in%' then
        null;
      else
        raise;
      end if;
  end;

  select count(*) into cnt
  from public.profiles_public
  where id = photo_p and display_name is not null;
  if cnt <> 1 then
    raise exception 'REG: anon should read public photographer projection';
  end if;

  select count(*) into cnt
  from public.surfhero_public_rankings
  where display_name = 'Surfer B Ranked' and eligible_minutes = 120;
  if cnt <> 1 then
    raise exception 'REG: anon must see non-photographer SurfHero ranking rows';
  end if;

  -- Public rankings must not expose surfer_id (private identifier).
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'surfhero_public_rankings'
      and column_name = 'surfer_id'
  ) then
    raise exception 'REG: surfhero_public_rankings must not expose surfer_id';
  end if;

  -- Authenticated stranger still cannot read private profile flags
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt
  from public.profiles
  where id = photo_p and matching_opt_in = true;
  if cnt <> 0 then
    raise exception 'REG: other users must not read photographer matching_opt_in';
  end if;

  reset role;
  raise notice 'HERO-5 follow-up regressions passed';
end $$;
