-- HERO-16: privacy-safe historical footage matching.
create extension if not exists pgcrypto;

do $$
declare
  photo_a uuid := gen_random_uuid();
  photo_b uuid := gen_random_uuid();
  surfer_a uuid := gen_random_uuid();
  surfer_b uuid := gen_random_uuid();
  beach_id uuid;
  other_beach uuid;
  drop_overlap uuid := gen_random_uuid();
  drop_adjacent uuid := gen_random_uuid();
  drop_wrong_beach uuid := gen_random_uuid();
  drop_removed uuid := gen_random_uuid();
  media_overlap uuid := gen_random_uuid();
  media_adjacent uuid := gen_random_uuid();
  media_wrong_beach uuid := gen_random_uuid();
  media_not_ready uuid := gen_random_uuid();
  media_removed_drop uuid := gen_random_uuid();
  media_removed_mod uuid := gen_random_uuid();
  req_ok uuid := gen_random_uuid();
  req_no_consent_profile uuid := gen_random_uuid();
  req_cancelled uuid := gen_random_uuid();
  req_other_surfer uuid := gen_random_uuid();
  surf_hours_session uuid := gen_random_uuid();
  candidate_count integer;
  auth_status text;
  match_result jsonb;
  raised boolean;
  standings_before integer;
  standings_after integer;
  claims_before integer;
  claims_after integer;
  ledger_before integer;
  ledger_after integer;
  -- Unique window so earlier CI SQL suites' leftover rincon media cannot collide.
  surf_day date := date '2028-03-15';
  t0 timestamptz := timestamptz '2028-03-15 10:00:00+00';
  t1 timestamptz := timestamptz '2028-03-15 12:00:00+00';
  t_adj_start timestamptz := timestamptz '2028-03-15 12:00:00+00';
  t_adj_end timestamptz := timestamptz '2028-03-15 13:00:00+00';
  req_auth uuid := gen_random_uuid();
  drop_auth uuid := gen_random_uuid();
  media_auth uuid := gen_random_uuid();
  candidate_auth uuid;
  auth_json jsonb;
begin
  select id into beach_id from public.beaches where slug = 'rincon' limit 1;
  select id into other_beach from public.beaches where slug = 'trestles' limit 1;
  if beach_id is null or other_beach is null then
    raise exception 'TEST: seed beaches rincon and trestles required';
  end if;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (photo_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero16-photo-a-' || photo_a::text || '@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"H16 Photo A"}'::jsonb, now(), now()),
    (photo_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero16-photo-b-' || photo_b::text || '@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"H16 Photo B"}'::jsonb, now(), now()),
    (surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero16-surfer-a-' || surfer_a::text || '@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"H16 Surfer A"}'::jsonb, now(), now()),
    (surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero16-surfer-b-' || surfer_b::text || '@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"H16 Surfer B"}'::jsonb, now(), now());

  update public.profiles set display_name = 'H16 Photo A', matching_opt_in = true where id = photo_a;
  update public.profiles set display_name = 'H16 Photo B', matching_opt_in = true where id = photo_b;
  update public.profiles set display_name = 'H16 Surfer A', matching_opt_in = true where id = surfer_a;
  update public.profiles set display_name = 'H16 Surfer B', matching_opt_in = true where id = surfer_b;

  insert into public.user_roles (user_id, role) values
    (photo_a, 'photographer'),
    (photo_b, 'photographer'),
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (photo_a, photo_b, surfer_a, surfer_b)
    and adult_confirmed_at is null;

  if has_function_privilege('anon', 'public.match_footage_search_request(uuid, integer)', 'execute') then
    raise exception 'anon must not execute match_footage_search_request';
  end if;
  if has_function_privilege('authenticated', 'public.match_footage_search_request(uuid, integer)', 'execute') then
    raise exception 'authenticated must not execute match_footage_search_request';
  end if;

  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, status
  ) values
    (drop_overlap, photo_a, beach_id, 'Overlap Drop', t0, t1, surf_day, 'ready'),
    (drop_adjacent, photo_a, beach_id, 'Adjacent Drop', t_adj_start, t_adj_end, surf_day, 'ready'),
    (drop_wrong_beach, photo_a, other_beach, 'Wrong Beach Drop', t0, t1, surf_day, 'ready'),
    -- Non-overlapping window: used only for drop-removal withdrawal coverage.
    (drop_removed, photo_a, beach_id, 'Removed Drop',
     timestamptz '2028-03-16 10:00:00+00', timestamptz '2028-03-16 12:00:00+00',
     date '2028-03-16', 'ready');

  -- Positive path: only one eligible media exists at first match.
  insert into storage.objects (bucket_id, name, owner, owner_id, version) values
    ('media-private', photo_a::text || '/2026/h16-overlap.jpg', photo_a, photo_a::text, 'v1');

  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values
    (media_overlap, photo_a, beach_id, drop_overlap, 'photo',
     'media-private', photo_a::text || '/2026/h16-overlap.jpg',
     'private', 'pending', 'ready', surf_day, 64, 'image/jpeg');

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values
    (req_ok, surfer_a, beach_id, 'self_reported', 'media_discovery', surf_day,
     t0, t1, now(), 'submitted'),
    (req_no_consent_profile, surfer_a, beach_id, 'self_reported', 'media_discovery', surf_day,
     t0, t1, now(), 'submitted'),
    (req_cancelled, surfer_a, beach_id, 'self_reported', 'media_discovery', surf_day,
     t0, t1, now(), 'cancelled'),
    (req_other_surfer, surfer_b, beach_id, 'self_reported', 'media_discovery', surf_day,
     t0, t1, now(), 'submitted');

  -- SurfHero-only session must never create footage candidates by itself.
  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    start_at, end_at, status
  ) values (
    surf_hours_session, surfer_a, beach_id, 'self_reported', 'surf_hours', surf_day,
    t0, t1, 'submitted'
  );

  select count(*) into standings_before from public.surfhero_monthly_standings;
  select count(*) into claims_before from public.identity_claims;
  select count(*) into ledger_before from public.beachhero_connection_ledger;

  -- Positive overlap match
  match_result := public.match_footage_search_request(req_ok, 25);
  if coalesce((match_result->>'ok')::boolean, false) is not true then
    raise exception 'consented overlapping request should match, got %', match_result;
  end if;
  if coalesce((match_result->>'inserted')::integer, 0) <> 1
     or coalesce((match_result->>'considered')::integer, 0) <> 1 then
    raise exception 'consented same-beach overlap must insert exactly one pending candidate, got %', match_result;
  end if;

  select count(*), min(authorization_status::text)
  into candidate_count, auth_status
  from public.footage_candidates
  where search_request_id = req_ok and media_asset_id = media_overlap;
  if candidate_count <> 1 or auth_status <> 'pending_auth' then
    raise exception 'overlap match must create one pending_auth candidate';
  end if;

  -- Negative media fixtures added after the positive match.
  insert into storage.objects (bucket_id, name, owner, owner_id, version) values
    ('media-private', photo_a::text || '/2026/h16-adjacent.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/h16-wrong.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/h16-uploading.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/h16-removed-drop.jpg', photo_a, photo_a::text, 'v1'),
    ('media-private', photo_a::text || '/2026/h16-removed-mod.jpg', photo_a, photo_a::text, 'v1');

  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values
    (media_adjacent, photo_a, beach_id, drop_adjacent, 'photo',
     'media-private', photo_a::text || '/2026/h16-adjacent.jpg',
     'private', 'pending', 'ready', surf_day, 64, 'image/jpeg'),
    (media_wrong_beach, photo_a, other_beach, drop_wrong_beach, 'photo',
     'media-private', photo_a::text || '/2026/h16-wrong.jpg',
     'private', 'pending', 'ready', surf_day, 64, 'image/jpeg'),
    (media_not_ready, photo_a, beach_id, drop_overlap, 'photo',
     'media-private', photo_a::text || '/2026/h16-uploading.jpg',
     'private', 'pending', 'uploading', surf_day, 64, 'image/jpeg'),
    (media_removed_drop, photo_a, beach_id, drop_removed, 'photo',
     'media-private', photo_a::text || '/2026/h16-removed-drop.jpg',
     'private', 'pending', 'ready', date '2028-03-16', 64, 'image/jpeg'),
    (media_removed_mod, photo_a, beach_id, drop_overlap, 'photo',
     'media-private', photo_a::text || '/2026/h16-removed-mod.jpg',
     'private', 'removed', 'ready', surf_day, 64, 'image/jpeg');

  match_result := public.match_footage_search_request(req_ok, 25);
  if exists (
    select 1 from public.footage_candidates
    where media_asset_id in (media_adjacent, media_wrong_beach, media_not_ready, media_removed_mod, media_removed_drop)
      and surfer_id = surfer_a
  ) then
    raise exception 'adjacent/wrong-beach/not-ready/removed media must not match';
  end if;

  -- Idempotent rerun
  match_result := public.match_footage_search_request(req_ok, 25);
  if coalesce((match_result->>'inserted')::integer, 0) <> 0 then
    raise exception 'rerun must not duplicate candidates, got %', match_result;
  end if;
  select count(*) into candidate_count
  from public.footage_candidates where search_request_id = req_ok;
  if candidate_count <> 1 then
    raise exception 'rerun must keep a single candidate row';
  end if;

  -- Opt-out blocks matching
  update public.profiles set matching_opt_in = false where id = surfer_a;
  -- First withdraw existing via opt-out trigger
  select count(*) into candidate_count
  from public.footage_candidates
  where search_request_id = req_ok and authorization_status = 'withdrawn';
  if candidate_count <> 1 then
    raise exception 'matching opt-out must withdraw existing candidates';
  end if;

  match_result := public.match_footage_search_request(req_no_consent_profile, 25);
  if coalesce((match_result->>'ok')::boolean, true) is not false
     or coalesce(match_result->>'reason', '') <> 'matching_opt_out' then
    raise exception 'opted-out surfer must not match, got %', match_result;
  end if;

  update public.profiles set matching_opt_in = true where id = surfer_a;

  -- Cancelled discovery does not match (HERO-19: cancelled inserts are tombstoned).
  match_result := public.match_footage_search_request(req_cancelled, 25);
  if coalesce((match_result->>'ok')::boolean, true) is not false
     or coalesce(match_result->>'reason', '') not in (
       'request_tombstoned',
       'request_not_matchable'
     ) then
    raise exception 'cancelled discovery must not match, got %', match_result;
  end if;

  -- Re-authorize path: create a fresh pending candidate then cancel request
  match_result := public.match_footage_search_request(req_ok, 25);
  -- existing withdrawn row blocks insert via unique key (do not revive)
  select authorization_status::text into auth_status
  from public.footage_candidates
  where surfer_id = surfer_a and media_asset_id = media_overlap;
  if auth_status <> 'withdrawn' then
    raise exception 'rerun must not revive withdrawn candidates';
  end if;

  -- Other surfer gets their own candidate, not surfer A's
  match_result := public.match_footage_search_request(req_other_surfer, 25);
  if coalesce((match_result->>'inserted')::integer, 0) <> 1 then
    raise exception 'second surfer should receive own pending candidate, got %', match_result;
  end if;

  -- Cross-account RLS
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  select count(*) into candidate_count
  from public.footage_candidates
  where surfer_id = surfer_b;
  if candidate_count <> 0 then
    raise exception 'surfer A must not read surfer B candidates';
  end if;

  select count(*) into candidate_count
  from public.footage_search_requests
  where surfer_id = surfer_b;
  if candidate_count <> 0 then
    raise exception 'surfer A must not read surfer B discovery requests';
  end if;

  perform set_config('request.jwt.claim.sub', photo_a::text, true);
  select count(*) into candidate_count from public.footage_candidates;
  if candidate_count <> 0 then
    raise exception 'photographer must not SELECT raw footage_candidates rows';
  end if;

  select count(*) into candidate_count
  from public.footage_search_requests
  where surfer_id in (surfer_a, surfer_b);
  if candidate_count <> 0 then
    raise exception 'photographer must not read discovery request rows';
  end if;

  -- Privacy-safe share queue exposes opaque ids only (no join back to raw candidate rows).
  select count(*) into candidate_count
  from public.footage_share_queue
  where media_asset_id = media_overlap
    and authorization_status = 'pending_auth';
  if candidate_count < 1 then
    raise exception 'photographer share queue should list pending owned-media candidates';
  end if;
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'footage_share_queue'
      and column_name in ('surfer_id', 'search_request_id', 'match_basis', 'created_at')
  ) then
    raise exception 'footage_share_queue must not expose surfer_id/search_request_id/match_basis/created_at';
  end if;

  set local role anon;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  begin
    select count(*) into candidate_count from public.footage_candidates;
  exception
    when insufficient_privilege then
      candidate_count := -1;
  end;
  if candidate_count not in (0, -1) then
    raise exception 'anon must not enumerate footage_candidates';
  end if;

  raised := false;
  begin
    perform public.match_footage_search_request(req_other_surfer, 25);
  exception
    when insufficient_privilege then
      raised := true;
    when others then
      if position('trusted service role' in sqlerrm) > 0 then
        raised := true;
      else
        raise;
      end if;
  end;
  if not raised then
    raise exception 'anon/authenticated context must not run matcher';
  end if;

  -- Withdrawal on media removal
  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  update public.footage_candidates
  set authorization_status = 'visible_to_surfer',
      authorized_at = now()
  where surfer_id = surfer_b and media_asset_id = media_overlap;

  update public.media_assets
  set moderation_status = 'removed'
  where id = media_overlap;

  select authorization_status::text into auth_status
  from public.footage_candidates
  where surfer_id = surfer_b and media_asset_id = media_overlap;
  if auth_status <> 'withdrawn' then
    raise exception 'media removal must withdraw authorized candidates';
  end if;

  -- Drop removal withdraws linked candidates (fresh media on removed drop)
  -- Use a new media+request pair for drop_removed path:
  -- media_removed_drop still pending; match for surfer_b already withdrawn for overlap media.
  -- Mark drop_removed as removed and ensure any candidates for its media withdraw.
  insert into public.footage_candidates (
    surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    surfer_b, media_removed_drop, req_other_surfer, 'pending_auth', 'beach_time_overlap'
  );

  update public.surf_drops set status = 'removed' where id = drop_removed;
  select authorization_status::text into auth_status
  from public.footage_candidates
  where media_asset_id = media_removed_drop;
  if auth_status <> 'withdrawn' then
    raise exception 'removed Surf Drop must withdraw linked candidates';
  end if;

  -- Cancel discovery withdraws
  insert into public.footage_candidates (
    surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    surfer_a, media_adjacent, req_ok, 'pending_auth', 'beach_time_overlap'
  );
  update public.footage_search_requests set status = 'cancelled' where id = req_ok;
  select authorization_status::text into auth_status
  from public.footage_candidates
  where media_asset_id = media_adjacent and surfer_id = surfer_a;
  if auth_status <> 'withdrawn' then
    raise exception 'cancelled discovery must withdraw its candidates';
  end if;

  -- authorize → cancel → reauth denied; provenance edits withdraw authorized previews
  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, status
  ) values (
    drop_auth, photo_a, beach_id, 'Auth Drop', t0, t1, surf_day, 'ready'
  );
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('media-private', photo_a::text || '/2026/h16-auth.jpg', photo_a, photo_a::text, 'v1');
  insert into public.media_assets (
    id, photographer_id, beach_id, surf_drop_id, media_type,
    storage_bucket, storage_path, visibility, moderation_status, status,
    capture_local_date, declared_byte_size, content_type
  ) values (
    media_auth, photo_a, beach_id, drop_auth, 'photo',
    'media-private', photo_a::text || '/2026/h16-auth.jpg',
    'private', 'pending', 'ready', surf_day, 64, 'image/jpeg'
  );
  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    req_auth, surfer_a, beach_id, 'self_reported', 'media_discovery', surf_day,
    t0, t1, now(), 'submitted'
  );
  update public.profiles set matching_opt_in = true where id = surfer_a;

  insert into public.footage_candidates (
    surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    surfer_a, media_auth, req_auth, 'pending_auth', 'beach_time_overlap'
  )
  returning id into candidate_auth;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  auth_json := public.authorize_footage_candidate(candidate_auth);
  if coalesce((auth_json->>'ok')::boolean, false) is not true then
    raise exception 'photographer authorize RPC should succeed, got %', auth_json;
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  update public.footage_search_requests set status = 'cancelled' where id = req_auth;

  select authorization_status::text into auth_status
  from public.footage_candidates where id = candidate_auth;
  if auth_status <> 'withdrawn' then
    raise exception 'cancellation must withdraw previously authorized candidates';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  raised := false;
  begin
    perform public.authorize_footage_candidate(candidate_auth);
  exception
    when others then
      raised := true;
      if position('withdrawn candidates cannot be reauthorized' in sqlerrm) = 0
         and position('live matching consent' in sqlerrm) = 0 then
        raise exception 'reauth after cancel should mention withdrawn/consent, got: %', sqlerrm;
      end if;
  end;
  if not raised then
    raise exception 'photographer must not reauthorize after consent cancellation';
  end if;

  set local role postgres;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  req_auth := gen_random_uuid();
  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    req_auth, surfer_b, beach_id, 'self_reported', 'media_discovery', surf_day,
    t0, t1, now(), 'submitted'
  );

  insert into public.footage_candidates (
    surfer_id, media_asset_id, search_request_id, authorization_status, match_basis, authorized_at
  ) values (
    surfer_b, media_auth, req_auth, 'visible_to_surfer', 'beach_time_overlap', now()
  )
  returning id into candidate_auth;

  update public.surf_drops
  set capture_end_at = capture_end_at + interval '1 hour'
  where id = drop_auth;

  select authorization_status::text into auth_status
  from public.footage_candidates where id = candidate_auth;
  if auth_status <> 'withdrawn' then
    raise exception 'capture window edit must withdraw previously authorized candidates';
  end if;

  insert into public.footage_candidates (
    surfer_id, media_asset_id, search_request_id, authorization_status, match_basis, authorized_at
  ) values (
    surfer_b, media_adjacent, req_auth, 'visible_to_surfer', 'beach_time_overlap', now()
  )
  returning id into candidate_auth;

  update public.footage_search_requests
  set approx_end_at = approx_end_at + interval '30 minutes'
  where id = req_auth;

  select authorization_status::text into auth_status
  from public.footage_candidates where id = candidate_auth;
  if auth_status <> 'withdrawn' then
    raise exception 'discovery time edit must withdraw previously authorized candidates';
  end if;

  select count(*) into standings_after from public.surfhero_monthly_standings;
  select count(*) into claims_after from public.identity_claims;
  select count(*) into ledger_after from public.beachhero_connection_ledger;

  if standings_after <> standings_before then
    raise exception 'matching must not write surfhero_monthly_standings';
  end if;
  if claims_after <> claims_before then
    raise exception 'matching must not write identity_claims';
  end if;
  if ledger_after <> ledger_before then
    raise exception 'matching must not write beachhero_connection_ledger';
  end if;

  if exists (
    select 1 from public.footage_candidates c
    join public.surf_sessions s on s.id = c.surf_session_id
    where s.id = surf_hours_session
  ) then
    raise exception 'SurfHero-only sessions must not produce footage candidates';
  end if;

  raise notice 'HERO-16 privacy-safe footage matching checks passed';
end;
$$;
