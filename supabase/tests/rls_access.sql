-- Runtime RLS access matrix for HERO-5 (local/staging only).
-- Requires migrations + seed applied. Creates disposable auth fixture users.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls_access.sql

create extension if not exists pgcrypto;

do $$
declare
  surfer_a uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
  surfer_b uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2';
  photo_p uuid := 'cccccccc-cccc-cccc-cccc-ccccccccccc3';
  mod_m uuid := 'dddddddd-dddd-dddd-dddd-ddddddddddd4';
  beach_id uuid;
  beach_tz text;
  session_a uuid;
  search_a uuid;
  private_media uuid;
  public_media uuid;
  v_candidate_id uuid;
  session_start timestamptz;
  session_end timestamptz;
  session_local_date date;
  cnt integer;
begin
  select id, timezone into beach_id, beach_tz from public.beaches where slug = 'rincon';
  if beach_id is null then
    raise exception 'seed beach rincon missing — run seed.sql first';
  end if;

  session_start := now() - interval '2 hours';
  session_end := now() - interval '1 hour';
  session_local_date := (session_start at time zone beach_tz)::date;

  -- Clean prior fixture runs
  delete from auth.users where id in (surfer_a, surfer_b, photo_p, mod_m);

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  )
  values
    (surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'surfer-a@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Surfer A"}'::jsonb, now(), now()),
    (surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'surfer-b@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Surfer B"}'::jsonb, now(), now()),
    (photo_p, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'photo-p@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Photo P"}'::jsonb, now(), now()),
    (mod_m, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'mod-m@example.test', crypt('not-used', gen_salt('bf')), now(),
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

  update public.profiles set matching_opt_in = true where id = surfer_a;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeee1',
    surfer_a, beach_id, 'self_reported', 'surf_hours', session_local_date,
    session_start, session_end, 'submitted'
  )
  returning id into session_a;

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    'ffffffff-ffff-ffff-ffff-fffffffffff1',
    surfer_a, beach_id, 'self_reported', 'media_discovery', current_date,
    now() - interval '3 hours', now() - interval '2 hours', now(), 'submitted'
  )
  returning id into search_a;

  private_media := '99999999-9999-9999-9999-999999999901';
  public_media := '99999999-9999-9999-9999-999999999902';

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date
  ) values
    (
      private_media,
      photo_p, beach_id, 'photo', 'media-private', photo_p::text || '/2026/private.jpg',
      'private', 'approved', 'ready', current_date
    ),
    (
      public_media,
      photo_p, beach_id, 'photo', 'media-public', photo_p::text || '/2026/public.jpg',
      'public', 'approved', 'ready', current_date
    );

  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    '88888888-8888-8888-8888-888888888801',
    surfer_a, private_media, search_a, 'pending_auth', 'beach_time_overlap'
  )
  returning id into v_candidate_id;

  -- -------- anon --------
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;

  select count(*) into cnt from public.beaches where slug = 'rincon';
  if cnt <> 1 then raise exception 'anon should read public beaches'; end if;

  select count(*) into cnt from public.surf_sessions;
  if cnt <> 0 then raise exception 'anon must not read surf_sessions'; end if;

  select count(*) into cnt from public.footage_search_requests;
  if cnt <> 0 then raise exception 'anon must not read footage_search_requests'; end if;

  select count(*) into cnt from public.media_assets where id = private_media;
  if cnt <> 0 then raise exception 'anon must not read private media'; end if;

  select count(*) into cnt from public.media_assets where id = public_media;
  if cnt <> 0 then
    raise exception 'anon must not read media_assets rows (use media_public_gallery)';
  end if;

  select count(*) into cnt from public.media_public_gallery where id = public_media;
  if cnt <> 1 then raise exception 'anon should read approved public media via gallery'; end if;

  -- -------- surfer A --------
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.surf_sessions where id = session_a;
  if cnt <> 1 then raise exception 'surfer A should read own session'; end if;

  select count(*) into cnt from public.footage_search_requests where id = search_a;
  if cnt <> 1 then raise exception 'surfer A should read own discovery request'; end if;

  select count(*) into cnt from public.media_assets where id = private_media;
  if cnt <> 0 then
    raise exception 'surfer A must not read private media without visible_to_surfer authorization';
  end if;

  -- Photographer authorizes via opaque RPC; surfer gets inbox preview, never raw paths
  reset role;
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.authorize_footage_candidate(v_candidate_id);

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.media_assets where id = private_media;
  if cnt <> 0 then
    raise exception 'authorized surfer must not SELECT media_assets (Storage paths / provenance)';
  end if;

  select count(*) into cnt
  from public.footage_inbox i
  where i.candidate_id = v_candidate_id and i.preview_available is true;
  if cnt <> 1 then
    raise exception 'authorized surfer should see preview_available via footage_inbox';
  end if;

  -- -------- surfer B (other surfer) --------
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.surf_sessions where id = session_a;
  if cnt <> 0 then raise exception 'surfer B must not read surfer A sessions'; end if;

  select count(*) into cnt from public.footage_search_requests where id = search_a;
  if cnt <> 0 then raise exception 'surfer B must not read surfer A discovery requests'; end if;

  select count(*) into cnt from public.media_assets where id = private_media;
  if cnt <> 0 then raise exception 'surfer B must not read A''s authorized private media'; end if;

  select count(*) into cnt
  from public.footage_inbox i
  where i.candidate_id = v_candidate_id;
  if cnt <> 0 then raise exception 'surfer B must not see A''s footage_inbox row'; end if;

  -- -------- photographer P --------
  reset role;
  perform set_config('request.jwt.claim.sub', photo_p::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.media_assets where id = private_media;
  if cnt <> 1 then raise exception 'photographer should read own private media'; end if;

  select count(*) into cnt from public.footage_search_requests where id = search_a;
  if cnt <> 0 then
    raise exception 'photographer must not read surfer discovery approx times';
  end if;

  select count(*) into cnt from public.surf_sessions where id = session_a;
  if cnt <> 0 then raise exception 'photographer must not read surfer sessions'; end if;

  -- -------- moderator --------
  reset role;
  perform set_config('request.jwt.claim.sub', mod_m::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.surf_sessions where id = session_a;
  if cnt <> 1 then raise exception 'moderator should read sessions for review'; end if;

  select count(*) into cnt from public.footage_search_requests where id = search_a;
  if cnt <> 1 then raise exception 'moderator should read discovery requests for review'; end if;

  reset role;
  raise notice 'HERO-5 RLS access matrix passed';
end $$;
