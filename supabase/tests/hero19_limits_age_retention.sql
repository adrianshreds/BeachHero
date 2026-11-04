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
  media_id_a uuid;
  media_id_b uuid;
  search_id uuid;
  candidate_id uuid;
  cnt integer;
  raised boolean;
  err text;
  purge_result jsonb;
  match_result jsonb;
  stored_created timestamptz;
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

  -- confirm_pilot_adult is service_role only
  if has_function_privilege(
    'authenticated',
    'public.confirm_pilot_adult(uuid, boolean)',
    'execute'
  ) then
    raise exception 'authenticated must not execute confirm_pilot_adult';
  end if;
  if has_function_privilege(
    'anon',
    'public.confirm_pilot_adult(uuid, boolean)',
    'execute'
  ) then
    raise exception 'anon must not execute confirm_pilot_adult';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Service-role path requires explicit true
  raised := false;
  begin
    perform public.confirm_pilot_adult(unconfirmed, false);
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_ADULT_REQUIRED:explicit_confirmation_required' in err) = 0 then
        raise exception 'confirm_pilot_adult(false) should require explicit true, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'confirm_pilot_adult without true must be rejected';
  end if;

  raised := false;
  begin
    perform public.confirm_pilot_adult(unconfirmed, null);
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_ADULT_REQUIRED:explicit_confirmation_required' in err) = 0 then
        raise exception 'confirm_pilot_adult(null) should require explicit true, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'confirm_pilot_adult(null) must be rejected';
  end if;

  -- Raw profile update still rejected after failed confirms
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', unconfirmed::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  raised := false;
  begin
    update public.profiles
    set adult_confirmed_at = now()
    where id = unconfirmed;
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_ADULT_REQUIRED:adult_confirmed_at is not client-editable' in err) = 0 then
        raise exception 'raw adult_confirmed_at update should still be blocked, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'client must not self-set adult_confirmed_at';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  perform public.confirm_pilot_adult(unconfirmed, true);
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
    )
    returning id into media_id;
    if i = 1 then media_id_a := media_id; else media_id_b := media_id; end if;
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

  -- Reserve/delete/retry must not bypass accounting
  delete from public.media_assets where id in (media_id_a, media_id_b);
  raised := false;
  begin
    insert into public.media_assets (
      photographer_id, beach_id, media_type, storage_bucket, storage_path,
      visibility, moderation_status, status, capture_local_date,
      declared_byte_size, content_type
    ) values (
      photo, beach, 'photo', 'media-private',
      photo::text || '/after-delete.jpg',
      'private', 'pending', 'uploading', current_date, 10, 'image/jpeg'
    );
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RATE_LIMIT:media_upload_reservations' in err) = 0 then
        raise exception 'reserve/delete/retry should still rate-limit, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'media reserve/delete/retry must not bypass rate limit';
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
  -- Client-supplied timestamps are ignored / immutable
  ------------------------------------------------------------------
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Raise media limit so timestamp tests can insert
  execute $f$create or replace function public.media_upload_reservation_limit_per_hour()
  returns integer language sql immutable as $s$ select 200 $s$ $f$;
  execute $f$create or replace function public.moderation_report_limit_per_day()
  returns integer language sql immutable as $s$ select 10 $s$ $f$;
  execute $f$create or replace function public.footage_search_request_limit_per_day()
  returns integer language sql immutable as $s$ select 20 $s$ $f$;

  -- Clear prior events so raised limits don't block timestamp fixtures
  delete from public.rate_limit_events where actor_id in (photo, surfer);

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', photo::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  insert into public.media_assets (
    photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type, created_at
  ) values (
    photo, beach, 'photo', 'media-private',
    photo::text || '/backdated-' || gen_random_uuid()::text || '.jpg',
    'private', 'pending', 'uploading', current_date, 10, 'image/jpeg',
    now() - interval '10 days'
  )
  returning id, created_at into media_id, stored_created;

  if stored_created < now() - interval '1 minute' then
    raise exception 'media backdated created_at must be forced to server now(), got %', stored_created;
  end if;

  raised := false;
  begin
    update public.media_assets
    set created_at = now() - interval '30 days'
    where id = media_id;
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RATE_LIMIT:created_at is not client-editable' in err) = 0 then
        raise exception 'media created_at update should be blocked, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'client must not update media created_at';
  end if;

  perform set_config('request.jwt.claim.sub', surfer::text, true);

  insert into public.moderation_reports (
    reporter_id, target_table, target_id, reason, status, created_at
  ) values (
    surfer, 'media_assets', gen_random_uuid(), 'spam', 'open',
    now() - interval '10 days'
  )
  returning id, created_at into media_id, stored_created;

  if stored_created < now() - interval '1 minute' then
    raise exception 'report backdated created_at must be forced to server now(), got %', stored_created;
  end if;

  -- Reporter RLS has no UPDATE; grant moderator so the created_at guard is reachable.
  reset role;
  insert into public.user_roles (user_id, role) values (surfer, 'moderator')
  on conflict do nothing;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  raised := false;
  begin
    update public.moderation_reports
    set created_at = now() - interval '30 days'
    where id = media_id;
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RATE_LIMIT:created_at is not client-editable' in err) = 0 then
        raise exception 'report created_at update should be blocked, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'client must not update report created_at';
  end if;

  reset role;
  delete from public.user_roles where user_id = surfer and role = 'moderator';
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  insert into public.footage_search_requests (
    surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status, created_at
  ) values (
    surfer, beach, 'self_reported', 'media_discovery', current_date,
    now() - interval '3 hours', now() - interval '2 hours', now(), 'submitted',
    now() + interval '100 days'
  )
  returning id, created_at into search_id, stored_created;

  if stored_created > now() + interval '1 minute' then
    raise exception 'search future created_at must be forced to server now(), got %', stored_created;
  end if;
  if stored_created < now() - interval '1 minute' then
    raise exception 'search created_at must be server now(), got %', stored_created;
  end if;

  raised := false;
  begin
    update public.footage_search_requests
    set created_at = now() - interval '30 days'
    where id = search_id;
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RATE_LIMIT:created_at is not client-editable' in err) = 0 then
        raise exception 'search created_at update should be blocked, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'client must not update search created_at';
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

  -- Authenticated resurrection attempt must fail; matching still creates no candidates
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  raised := false;
  begin
    update public.footage_search_requests
    set tombstoned_at = null,
        beach_id = beach,
        local_surf_date = current_date,
        approx_start_at = now() - interval '3 hours',
        approx_end_at = now() - interval '1 hour',
        consent_at = now(),
        status = 'submitted'
    where id = search_id;
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RETENTION:tombstone is irreversible' in err) = 0 then
        raise exception 'tombstone restoration should be rejected, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'authenticated must not restore a tombstoned search';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  select count(*)::integer into cnt
  from public.footage_candidates
  where search_request_id = search_id
    and authorization_status = 'pending_auth';

  match_result := public.match_footage_search_request(search_id, 25);
  if coalesce((match_result->>'ok')::boolean, true) is not false then
    raise exception 'matching after restoration attempt must not rematch, got %', match_result;
  end if;
  if coalesce((match_result->>'inserted')::integer, -1) <> 0 then
    raise exception 'matching after restoration attempt must insert 0 candidates, got %', match_result;
  end if;
  if (
    select count(*)::integer
    from public.footage_candidates
    where search_request_id = search_id
      and authorization_status = 'pending_auth'
  ) <> cnt then
    raise exception 'restoration attempt must not create new match candidates';
  end if;

  -- Direct cancelled INSERT must be redacted immediately
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', surfer::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  search_id := gen_random_uuid();
  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    search_id, surfer, beach, 'self_reported', 'media_discovery', current_date,
    now() - interval '3 hours', now() - interval '1 hour', now(), 'cancelled'
  );

  if (select tombstoned_at is null from public.footage_search_requests where id = search_id) then
    raise exception 'cancelled insert must be tombstoned immediately';
  end if;
  if (select beach_id from public.footage_search_requests where id = search_id) is not null
     or (select consent_at from public.footage_search_requests where id = search_id) is not null
     or (select approx_start_at from public.footage_search_requests where id = search_id) is not null then
    raise exception 'cancelled insert must strip beach/date/time/consent';
  end if;

  -- Update that leaves status cancelled must not restore details
  raised := false;
  begin
    update public.footage_search_requests
    set beach_id = beach,
        local_surf_date = current_date,
        approx_start_at = now() - interval '2 hours',
        approx_end_at = now() - interval '1 hour',
        consent_at = now()
    where id = search_id;
  exception
    when others then
      raised := true;
      err := sqlerrm;
      if position('BH_RETENTION:tombstone is irreversible' in err) = 0
         and position('footage_search_cancelled_tombstoned' in err) = 0
         and position('footage_search_time_order' in err) = 0 then
        raise exception 'cancelled-row detail restore should be rejected, got: %', err;
      end if;
  end;
  if not raised then
    raise exception 'update leaving status cancelled must not restore details';
  end if;
  if (select beach_id from public.footage_search_requests where id = search_id) is not null then
    raise exception 'cancelled search must remain redacted after failed restore';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  -- Aged search (not cancelled) is purged by retention job.
  -- Service may set created_at for fixtures; clients cannot.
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

  -- Clients cannot write rate_limit_events directly
  raised := false;
  begin
    insert into public.rate_limit_events (actor_id, category)
    values (surfer, 'footage_search_requests');
  exception
    when insufficient_privilege then
      raised := true;
    when others then
      raised := true;
  end;
  if not raised then
    raise exception 'authenticated must not insert rate_limit_events';
  end if;

  ------------------------------------------------------------------
  -- Upgrade regression: legacy cancelled row → backfill → constraint
  ------------------------------------------------------------------
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);

  search_id := gen_random_uuid();
  media_id := gen_random_uuid();
  candidate_id := gen_random_uuid();

  insert into public.media_assets (
    id, photographer_id, beach_id, media_type, storage_bucket, storage_path,
    visibility, moderation_status, status, capture_local_date,
    declared_byte_size, content_type
  ) values (
    media_id, photo, beach, 'photo', 'media-private',
    photo::text || '/legacy-cancel.jpg', 'private', 'pending', 'ready', current_date,
    10, 'image/jpeg'
  );

  -- Simulate pre-migration cancelled row (detail present, tombstoned_at null).
  -- Drop the cancelled⇒tombstoned check and the tombstone triggers so the
  -- legacy shape can exist long enough to exercise the backfill helper.
  -- (session_replication_role needs superuser, which CI's postgres lacks.)
  alter table public.footage_search_requests
    drop constraint if exists footage_search_cancelled_tombstoned;
  drop trigger if exists footage_search_tombstone_invariant on public.footage_search_requests;
  drop trigger if exists footage_search_cancel_tombstone on public.footage_search_requests;

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status, tombstoned_at
  ) values (
    search_id, surfer, beach, 'self_reported', 'media_discovery', current_date,
    now() - interval '3 hours', now() - interval '1 hour', now(), 'cancelled', null
  );

  insert into public.footage_candidates (
    id, surfer_id, media_asset_id, search_request_id, authorization_status, match_basis
  ) values (
    candidate_id, surfer, media_id, search_id, 'pending_auth', 'beach_time_overlap'
  );


  if (select tombstoned_at from public.footage_search_requests where id = search_id) is not null then
    raise exception 'legacy cancelled fixture must start with tombstoned_at null';
  end if;
  if (select beach_id from public.footage_search_requests where id = search_id) is null then
    raise exception 'legacy cancelled fixture must retain beach detail before backfill';
  end if;

  if public.backfill_cancelled_footage_search_tombstones() < 1 then
    raise exception 'backfill must tombstone the legacy cancelled search';
  end if;

  if (select tombstoned_at is null from public.footage_search_requests where id = search_id) then
    raise exception 'backfill must set tombstoned_at on legacy cancelled search';
  end if;
  if (select beach_id from public.footage_search_requests where id = search_id) is not null
     or (select consent_at from public.footage_search_requests where id = search_id) is not null
     or (select approx_start_at from public.footage_search_requests where id = search_id) is not null then
    raise exception 'backfill must redact legacy cancelled search detail';
  end if;
  if (select authorization_status::text from public.footage_candidates where id = candidate_id)
     <> 'withdrawn' then
    raise exception 'backfill must withdraw legacy cancelled candidates';
  end if;
  if (select match_basis from public.footage_candidates where id = candidate_id) <> 'redacted' then
    raise exception 'backfill must redact withdrawn candidate extras';
  end if;

  alter table public.footage_search_requests
    add constraint footage_search_cancelled_tombstoned check (
      status is distinct from 'cancelled'
      or (
        tombstoned_at is not null
        and beach_id is null
        and local_surf_date is null
        and approx_start_at is null
        and approx_end_at is null
        and consent_at is null
        and referral_token_id is null
        and surf_drop_id is null
        and surf_session_id is null
      )
    );

  create trigger footage_search_tombstone_invariant
    before insert or update on public.footage_search_requests
    for each row execute function public.footage_search_tombstone_invariant();
  create trigger footage_search_cancel_tombstone
    after insert or update of status on public.footage_search_requests
    for each row
    when (new.status = 'cancelled')
    execute function public.footage_search_immediate_tombstone();

  reset role;
  -- require_pilot_adult is internal: clients cannot probe another user's status.
  if has_function_privilege('authenticated', 'public.require_pilot_adult(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public.require_pilot_adult(uuid)', 'EXECUTE') then
    raise exception 'clients must not execute require_pilot_adult';
  end if;

  -- Service-only/internal SECURITY DEFINER helpers: no direct client EXECUTE.
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.proname in (
        'tombstone_footage_search_request',
        'redact_withdrawn_footage_candidate',
        'backfill_cancelled_footage_search_tombstones',
        'purge_footage_search_retention',
        'enforce_and_record_rate_limit',
        'confirm_pilot_adult',
        'require_pilot_adult'
      )
      and (has_function_privilege('anon', p.oid, 'EXECUTE')
           or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  ) then
    raise exception 'clients must not execute HERO-19 service-only helpers';
  end if;

  -- Cross-user: an authenticated client cannot tombstone another user's search.
  declare
    victim_search uuid := gen_random_uuid();
    denied boolean := false;
  begin
    insert into public.footage_search_requests (
      id, surfer_id, beach_id, source, purpose, local_surf_date,
      approx_start_at, approx_end_at, consent_at, status
    ) values (
      victim_search, surfer, beach, 'self_reported', 'media_discovery', current_date,
      now() - interval '3 hours', now() - interval '1 hour', now(), 'submitted'
    );
    set local role authenticated;
    perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    begin
      perform public.tombstone_footage_search_request(victim_search);
    exception when insufficient_privilege then
      denied := true;
    end;
    reset role;
    if not denied then
      raise exception 'authenticated must not tombstone another user''s search';
    end if;
    if (select tombstoned_at from public.footage_search_requests where id = victim_search) is not null then
      raise exception 'victim search must remain intact after denied tombstone';
    end if;
  end;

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
