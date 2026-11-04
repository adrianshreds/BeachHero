-- HERO-19 Part B1: rate limits, pilot 18+ gate, search retention.
-- Runs in a transaction and rolls back its own fixtures.
create extension if not exists pgcrypto;

begin;

do $$
declare
  photo uuid := gen_random_uuid();
  surfer uuid := gen_random_uuid();
  unconfirmed uuid := gen_random_uuid();
  beach uuid;
  media_id uuid;
  search_id uuid;
  candidate_id uuid;
  cnt integer;
  raised boolean;
  err text;
  purge_result jsonb;
  match_result jsonb;
  i integer;
begin
  select id into beach from public.beaches where is_public order by slug limit 1;
  if beach is null then
    raise exception 'seed beach required';
  end if;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (photo, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19b-photo@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    (surfer, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19b-surfer@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()),
    (unconfirmed, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero19b-minor@example.test', crypt('not-used', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now());

  insert into public.user_roles (user_id, role) values
    (photo, 'photographer'),
    (surfer, 'surfer'),
    (unconfirmed, 'surfer'),
    (unconfirmed, 'photographer')
  on conflict do nothing;

  update public.profiles
  set adult_confirmed_at = now(), matching_opt_in = true
  where id in (photo, surfer);

  -- Limit functions exist and use provisional defaults.
  if public.media_upload_reservation_limit_per_hour() <> 200 then
    raise exception 'media upload limit helper should be 200';
  end if;
  if public.moderation_report_limit_per_day() <> 10 then
    raise exception 'report limit helper should be 10';
  end if;
  if public.footage_search_request_limit_per_day() <> 20 then
    raise exception 'search limit helper should be 20';
  end if;
  if public.footage_search_retention_days() <> 90 then
    raise exception 'retention days helper should be 90';
  end if;

  -- Temporarily lower limits for N / N+1 coverage, then restore.
  execute $f$create or replace function public.media_upload_reservation_limit_per_hour()
  returns integer language sql immutable as $s$ select 2 $s$ $f$;
  execute $f$create or replace function public.moderation_report_limit_per_day()
  returns integer language sql immutable as $s$ select 2 $s$ $f$;
  execute $f$create or replace function public.footage_search_request_limit_per_day()
  returns integer language sql immutable as $s$ select 2 $s$ $f$;

  ------------------------------------------------------------------
  -- Adult gate: unconfirmed denied; confirmed allowed
  ------------------------------------------------------------------
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', unconfirmed::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  raised := false;
  begin
    insert into public.media_assets (
      photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date,
      declared_byte_size, content_type
    ) values (
      unconfirmed, beach, 'photo', 'media-private', unconfirmed::text || '/u.jpg',
      'private', 'pending', 'uploading', current_date, 10, 'image/jpeg'
    );
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_ADULT_REQUIRED:pilot_18_plus' in err) = 0 then
        raise exception 'unconfirmed media insert should raise adult gate, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'unconfirmed adult must not reserve media uploads';
  end if;

  raised := false;
  begin
    insert into public.footage_search_requests (
      surfer_id, beach_id, source, purpose, local_surf_date,
      approx_start_at, approx_end_at, consent_at, status
    ) values (
      unconfirmed, beach, 'self_reported', 'media_discovery', current_date,
      now() - interval '2 hours', now() - interval '1 hour', now(), 'submitted'
    );
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_ADULT_REQUIRED:pilot_18_plus' in err) = 0 then
        raise exception 'unconfirmed search insert should raise adult gate, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'unconfirmed adult must not create footage searches';
  end if;

  raised := false;
  begin
    insert into public.moderation_reports (
      reporter_id, target_table, target_id, reason, status
    ) values (
      unconfirmed, 'media_assets', gen_random_uuid(), 'spam', 'open'
    );
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_ADULT_REQUIRED:pilot_18_plus' in err) = 0 then
        raise exception 'unconfirmed report insert should raise adult gate, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'unconfirmed adult must not create moderation reports';
  end if;

  -- Client cannot self-set adult_confirmed_at
  raised := false;
  begin
    update public.profiles
    set adult_confirmed_at = now() - interval '1 day'
    where id = unconfirmed;
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_ADULT_REQUIRED:adult_confirmed_at is not client-editable' in err) = 0 then
        raise exception 'raw adult_confirmed_at update should be blocked, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'client must not self-set adult_confirmed_at';
  end if;

  perform public.confirm_pilot_adult();
  if (select adult_confirmed_at from public.profiles where id = unconfirmed) is null then
    raise exception 'confirm_pilot_adult must set adult_confirmed_at';
  end if;

  ------------------------------------------------------------------
  -- Rate limits trip at N+1, not N (media / reports / searches)
  ------------------------------------------------------------------
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Confirm unconfirmed for remaining tests via service path already done.
  -- Media: photographer with limit=2
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  for i in 1..2 loop
    insert into public.media_assets (
      photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date,
      declared_byte_size, content_type
    ) values (
      photo, beach, 'photo', 'media-private',
      photo::text || '/lim-' || i::text || '-' || gen_random_uuid()::text || '.jpg',
      'private', 'pending', 'uploading', current_date, 10, 'image/jpeg'
    );
  end loop;

  raised := false;
  begin
    insert into public.media_assets (
      photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date,
      declared_byte_size, content_type
    ) values (
      photo, beach, 'photo', 'media-private',
      photo::text || '/lim-overflow.jpg',
      'private', 'pending', 'uploading', current_date, 10, 'image/jpeg'
    );
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RATE_LIMIT:media_upload_reservations' in err) = 0 then
        raise exception 'media N+1 should rate-limit, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'media upload limit must trip at N+1';
  end if;

  -- Reports
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  for i in 1..2 loop
    insert into public.moderation_reports (
      reporter_id, target_table, target_id, reason, status
    ) values (
      surfer, 'media_assets', gen_random_uuid(), 'spam', 'open'
    );
  end loop;

  raised := false;
  begin
    insert into public.moderation_reports (
      reporter_id, target_table, target_id, reason, status
    ) values (
      surfer, 'media_assets', gen_random_uuid(), 'spam', 'open'
    );
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RATE_LIMIT:moderation_reports' in err) = 0 then
        raise exception 'report N+1 should rate-limit, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'moderation report limit must trip at N+1';
  end if;

  -- Searches
  for i in 1..2 loop
    insert into public.footage_search_requests (
      surfer_id, beach_id, source, purpose, local_surf_date,
      approx_start_at, approx_end_at, consent_at, status
    ) values (
      surfer, beach, 'self_reported', 'media_discovery', current_date,
      now() - interval '3 hours', now() - interval '2 hours', now(), 'submitted'
    );
  end loop;

  raised := false;
  begin
    insert into public.footage_search_requests (
      surfer_id, beach_id, source, purpose, local_surf_date,
      approx_start_at, approx_end_at, consent_at, status
    ) values (
      surfer, beach, 'self_reported', 'media_discovery', current_date,
      now() - interval '3 hours', now() - interval '2 hours', now(), 'submitted'
    );
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RATE_LIMIT:footage_search_requests' in err) = 0 then
        raise exception 'search N+1 should rate-limit, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'footage search limit must trip at N+1';
  end if;

  ------------------------------------------------------------------
  -- Retention: cancel tombstones immediately; aged purge; no rematch
  ------------------------------------------------------------------
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Restore production provisional limits before retention / match checks.
  execute $f$create or replace function public.media_upload_reservation_limit_per_hour()
  returns integer language sql immutable as $s$ select 200 $s$ $f$;
  execute $f$create or replace function public.moderation_report_limit_per_day()
  returns integer language sql immutable as $s$ select 10 $s$ $f$;
  execute $f$create or replace function public.footage_search_request_limit_per_day()
  returns integer language sql immutable as $s$ select 20 $s$ $f$;

  search_id := gen_random_uuid();
  media_id := gen_random_uuid();

  insert into public.surf_drops (
    id, photographer_id, beach_id, title,
    capture_start_at, capture_end_at, capture_local_date, status
  ) values (
    gen_random_uuid(), photo, beach, 'Hero19 retention drop',
    now() - interval '3 hours', now() - interval '1 hour', current_date, 'ready'
  );

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values (
    media_id, photo, beach, 'photo', 'media-private',
    photo::text || '/ret.jpg', 'private', 'pending', 'ready', current_date,
    10, 'image/jpeg'
  );

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    search_id, surfer, beach, 'self_reported', 'media_discovery', current_date,
    now() - interval '3 hours', now() - interval '1 hour', now(), 'submitted'
  );

  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    gen_random_uuid(), surfer, media_id, search_id, 'pending_auth', 'beach_time_overlap'
  )
  returning id into candidate_id;

  update public.footage_search_requests
  set status = 'cancelled'
  where id = search_id;

  if (select tombstoned_at is null from public.footage_search_requests where id = search_id) then
    raise exception 'cancelled search must be tombstoned immediately';
  end if;
  if (select beach_id from public.footage_search_requests where id = search_id) is not null
     or (select approx_start_at from public.footage_search_requests where id = search_id) is not null
     or (select local_surf_date from public.footage_search_requests where id = search_id) is not null
     or (select consent_at from public.footage_search_requests where id = search_id) is not null then
    raise exception 'tombstoned search must strip beach/date/time/consent';
  end if;

  select c.authorization_status::text into err
  from public.footage_candidates c where c.id = candidate_id;
  if err <> 'withdrawn' then
    raise exception 'cancel must withdraw candidates, got %', err;
  end if;
  if (select match_basis from public.footage_candidates where id = candidate_id) <> 'redacted' then
    raise exception 'withdrawn candidate match_basis must be redacted';
  end if;

  match_result := public.match_footage_search_request(search_id, 25);
  if coalesce((match_result->>'ok')::boolean, true) is not false
     or (match_result->>'reason') not in ('request_tombstoned', 'request_not_matchable') then
    raise exception 'matching must ignore tombstones, got %', match_result;
  end if;

  -- Aged search (not cancelled) is purged by retention job.
  search_id := gen_random_uuid();
  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status, created_at
  ) values (
    search_id, surfer, beach, 'self_reported', 'media_discovery', current_date,
    now() - interval '3 hours', now() - interval '1 hour', now(), 'completed',
    now() - interval '91 days'
  );

  purge_result := public.purge_footage_search_retention(now());
  if coalesce((purge_result->>'ok')::boolean, false) is not true then
    raise exception 'purge should succeed, got %', purge_result;
  end if;
  if (select tombstoned_at is null from public.footage_search_requests where id = search_id) then
    raise exception 'aged search must be tombstoned by purge';
  end if;
  if (select beach_id from public.footage_search_requests where id = search_id) is not null then
    raise exception 'purged search must have no beach_id';
  end if;

  -- Idempotent second purge
  purge_result := public.purge_footage_search_retention(now());
  if coalesce((purge_result->>'searches_tombstoned')::integer, -1) <> 0 then
    raise exception 'second purge should tombstone 0 additional searches, got %', purge_result;
  end if;

  match_result := public.match_footage_search_request(search_id, 25);
  if coalesce((match_result->>'ok')::boolean, true) is not false then
    raise exception 'purged tombstone must not rematch';
  end if;

  -- Authenticated clients cannot execute purge
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  raised := false;
  begin
    perform public.purge_footage_search_retention(now());
  exception
    when insufficient_privilege then
      raised := true;
    when others then
      raised := true;
  end;
  if not raised then
    raise exception 'authenticated must not execute purge_footage_search_retention';
  end if;

  reset role;
  raise notice 'hero19_limits_age_retention ok';
end;
$$;

-- Restore limit helpers outside the rolled-back DO (function REPLACE is transactional
-- in PostgreSQL when the whole script is wrapped in begin/commit). Restore explicitly
-- for safety if an earlier statement replaced them and the DO aborted mid-way.
create or replace function public.media_upload_reservation_limit_per_hour()
returns integer language sql immutable as $$ select 200 $$;
create or replace function public.moderation_report_limit_per_day()
returns integer language sql immutable as $$ select 10 $$;
create or replace function public.footage_search_request_limit_per_day()
returns integer language sql immutable as $$ select 20 $$;

rollback;
