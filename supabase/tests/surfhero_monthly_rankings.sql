-- HERO-14: SurfHero monthly ranking aggregation, archives, privacy, and negatives.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/surfhero_monthly_rankings.sql

create extension if not exists pgcrypto;

do $$
declare
  surfer_a uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d401';
  surfer_b uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d402';
  surfer_c uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d403';
  mod_a uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d404';
  rincon uuid;
  trestles uuid;
  beach_tz text;
  session_a1 uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d411';
  session_a2 uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d412';
  session_b1 uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d413';
  session_c1 uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d414';
  session_cross uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d415';
  session_dst uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d416';
  session_draft uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d417';
  session_other_beach uuid := 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d418';
  start_ts timestamptz;
  end_ts timestamptz;
  minutes integer;
  cnt integer;
  rank_a integer;
  rank_b integer;
  tied boolean;
  raised boolean;
  archived_minutes integer;
  live_minutes integer;
  -- Use months unused by other suites so leftover eligible fixtures cannot pollute ranks.
  month_oct date := date '2025-08-01';
  month_jan date := date '2025-01-01';
  month_feb date := date '2025-02-01';
begin
  select id, timezone into rincon, beach_tz from public.beaches where slug = 'rincon';
  select id into trestles from public.beaches where slug = 'trestles';
  if rincon is null or trestles is null then
    raise exception 'seed beaches missing';
  end if;

  delete from public.surfhero_month_archive_entries
  where beach_id in (rincon, trestles)
    and month_start in (month_oct, month_jan, month_feb);
  delete from public.surfhero_month_closures
  where beach_id in (rincon, trestles)
    and month_start in (month_oct, month_jan, month_feb);
  delete from public.surfhero_monthly_standings
  where beach_id in (rincon, trestles)
    and month_start in (month_oct, month_jan, month_feb);
  delete from public.session_audit_events
  where surf_session_id in (
    session_a1, session_a2, session_b1, session_c1, session_cross,
    session_dst, session_draft, session_other_beach
  );
  delete from public.moderation_actions
  where target_id in (
    session_a1, session_a2, session_b1, session_c1, session_cross,
    session_dst, session_draft, session_other_beach
  );
  delete from public.surf_sessions
  where id in (
    session_a1, session_a2, session_b1, session_c1, session_cross,
    session_dst, session_draft, session_other_beach
  ) or surfer_id in (surfer_a, surfer_b, surfer_c, mod_a);
  delete from public.user_roles where user_id in (surfer_a, surfer_b, surfer_c, mod_a);
  delete from auth.users where id in (surfer_a, surfer_b, surfer_c, mod_a);

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero14-a@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb,
     '{"display_name":"Hero14 A"}'::jsonb, now(), now()),
    (surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero14-b@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb,
     '{"display_name":"Hero14 B"}'::jsonb, now(), now()),
    (surfer_c, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero14-c@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb,
     '{"display_name":"Hero14 C"}'::jsonb, now(), now()),
    (mod_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'hero14-mod@example.test', crypt('x', gen_salt('bf')), now(),
     '{"provider":"email","providers":["email"]}'::jsonb,
     '{"display_name":"Hero14 Mod"}'::jsonb, now(), now());

  update public.profiles set display_name = 'Hero14 A' where id = surfer_a;
  update public.profiles set display_name = 'Hero14 B' where id = surfer_b;
  update public.profiles set display_name = 'Hero14 C' where id = surfer_c;

  insert into public.user_roles (user_id, role) values
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer'),
    (surfer_c, 'surfer'),
    (mod_a, 'moderator'),
    (mod_a, 'surfer')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (surfer_a, surfer_b, surfer_c, mod_a)
    and adult_confirmed_at is null;

  -- ========================================================================
  -- Month attribution helpers (DST + midnight boundaries)
  -- ========================================================================
  -- LA spring-forward 2026-03-08: 2h wall session across DST.
  start_ts := timestamptz '2026-03-08 08:00:00-08';
  end_ts := timestamptz '2026-03-08 11:00:00-07';
  select coalesce(sum(m.minutes), 0) into minutes
  from public.surfhero_session_month_minutes(rincon, start_ts, end_ts, 120) m;
  if minutes <> 120 then
    raise exception 'DST-safe month split must preserve eligible minutes (got %)', minutes;
  end if;

  -- Cross month on a non-DST boundary: Jan 31 22:00 – Feb 1 02:00 local = 4h.
  start_ts := ('2025-01-31 22:00:00'::timestamp at time zone beach_tz);
  end_ts := ('2025-02-01 02:00:00'::timestamp at time zone beach_tz);
  select m.minutes into minutes
  from public.surfhero_session_month_minutes(rincon, start_ts, end_ts, 240) m
  where m.month_start = month_jan;
  if minutes is distinct from 120 then
    raise exception 'January slice of cross-month session expected 120, got %', minutes;
  end if;
  select m.minutes into minutes
  from public.surfhero_session_month_minutes(rincon, start_ts, end_ts, 240) m
  where m.month_start = month_feb;
  if minutes is distinct from 120 then
    raise exception 'February slice of cross-month session expected 120, got %', minutes;
  end if;

  -- ========================================================================
  -- Create confirmable sessions as surfers, then approve as moderator
  -- ========================================================================
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  start_ts := ('2025-08-10 08:00:00'::timestamp at time zone beach_tz);
  end_ts := start_ts + interval '2 hours';
  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values
    (session_a1, surfer_a, rincon, 'self_reported', 'surf_hours', date '2025-08-10',
      start_ts, end_ts, 'draft'),
    (session_a2, surfer_a, rincon, 'self_reported', 'surf_hours', date '2025-08-12',
      start_ts + interval '2 days', end_ts + interval '2 days' + interval '1 hour', 'draft'),
    (session_cross, surfer_a, rincon, 'self_reported', 'surf_hours', date '2025-01-31',
      ('2025-01-31 22:00:00'::timestamp at time zone beach_tz),
      ('2025-02-01 02:00:00'::timestamp at time zone beach_tz), 'draft'),
    (session_draft, surfer_a, rincon, 'self_reported', 'surf_hours', date '2025-08-15',
      start_ts + interval '5 days', end_ts + interval '5 days', 'draft');

  perform public.confirm_surf_session(session_a1, 'yes', start_ts, end_ts, null);
  perform public.confirm_surf_session(
    session_a2, 'yes',
    start_ts + interval '2 days',
    end_ts + interval '2 days' + interval '1 hour',
    null
  );
  perform public.confirm_surf_session(
    session_cross, 'yes',
    ('2025-01-31 22:00:00'::timestamp at time zone beach_tz),
    ('2025-02-01 02:00:00'::timestamp at time zone beach_tz),
    null
  );

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  set local role authenticated;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values
    (session_b1, surfer_b, rincon, 'self_reported', 'surf_hours', date '2025-08-11',
      start_ts + interval '1 day', end_ts + interval '1 day' + interval '1 hour', 'draft'),
    (session_other_beach, surfer_b, trestles, 'self_reported', 'surf_hours', date '2025-08-14',
      start_ts + interval '4 days', end_ts + interval '4 days' + interval '3 hours', 'draft');

  perform public.confirm_surf_session(
    session_b1, 'yes',
    start_ts + interval '1 day',
    end_ts + interval '1 day' + interval '1 hour',
    null
  );
  perform public.confirm_surf_session(
    session_other_beach, 'yes',
    start_ts + interval '4 days',
    end_ts + interval '4 days' + interval '3 hours',
    null
  );

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_c::text, true);
  set local role authenticated;

  -- Tie with B at 3h for Rincon October (after approvals below).
  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    session_c1, surfer_c, rincon, 'self_reported', 'surf_hours', date '2025-08-13',
    start_ts + interval '3 days',
    end_ts + interval '3 days' + interval '1 hour',
    'draft'
  );
  perform public.confirm_surf_session(
    session_c1, 'yes',
    start_ts + interval '3 days',
    end_ts + interval '3 days' + interval '1 hour',
    null
  );

  reset role;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  set local role authenticated;

  perform public.review_surf_session_eligibility(session_a1, 'eligible', 'ok');
  perform public.review_surf_session_eligibility(session_a2, 'eligible', 'ok');
  perform public.review_surf_session_eligibility(session_cross, 'eligible', 'ok');
  perform public.review_surf_session_eligibility(session_b1, 'eligible', 'ok');
  perform public.review_surf_session_eligibility(session_c1, 'eligible', 'ok');
  perform public.review_surf_session_eligibility(session_other_beach, 'eligible', 'ok');

  reset role;

  -- Draft must not count.
  select count(*) into cnt
  from public.surfhero_monthly_standings
  where beach_id = rincon and month_start = month_oct and surfer_id = surfer_a;
  if cnt < 1 then
    raise exception 'eligible sessions must populate standings';
  end if;

  select eligible_minutes into minutes
  from public.surfhero_monthly_standings
  where beach_id = rincon and month_start = month_oct and surfer_id = surfer_a;
  -- A August: 2h + 3h = 5h = 300 (cross-month is Jan/Feb)
  if minutes is distinct from 300 then
    raise exception 'A August minutes expected 300, got %', minutes;
  end if;

  select eligible_minutes into minutes
  from public.surfhero_monthly_standings
  where beach_id = rincon and month_start = month_jan and surfer_id = surfer_a;
  if minutes is distinct from 120 then
    raise exception 'A January cross-month minutes expected 120, got %', minutes;
  end if;

  select eligible_minutes into minutes
  from public.surfhero_monthly_standings
  where beach_id = rincon and month_start = month_feb and surfer_id = surfer_a;
  if minutes is distinct from 120 then
    raise exception 'A February cross-month minutes expected 120, got %', minutes;
  end if;

  select eligible_minutes into minutes
  from public.surfhero_monthly_standings
  where beach_id = rincon and month_start = month_oct and surfer_id = surfer_b;
  if minutes is distinct from 180 then
    raise exception 'B August minutes expected 180, got %', minutes;
  end if;

  select eligible_minutes into minutes
  from public.surfhero_monthly_standings
  where beach_id = trestles and month_start = month_oct and surfer_id = surfer_b;
  if minutes is distinct from 300 then
    raise exception 'B Trestles minutes must stay on that beach (expected 300, got %)', minutes;
  end if;

  -- Empty board: Malibu August 2025 has no eligible sessions.
  select count(*) into cnt
  from public.surfhero_public_rankings
  where beach_slug = 'malibu' and month_start = month_oct;
  if cnt <> 0 then
    raise exception 'empty leaderboards must stay empty';
  end if;

  -- Ties: B and C both 180 → same rank 2, C marked tied.
  select rank into rank_a
  from public.surfhero_public_rankings
  where beach_slug = 'rincon' and month_start = month_oct and display_name = 'Hero14 A';
  select rank, tied_with_previous into rank_b, tied
  from public.surfhero_public_rankings
  where beach_slug = 'rincon' and month_start = month_oct and display_name = 'Hero14 C';
  if rank_a is distinct from 1 then
    raise exception 'A should rank 1, got %', rank_a;
  end if;
  if rank_b is distinct from 2 or tied is not true then
    raise exception 'C should be tied at rank 2 (rank=%, tied=%)', rank_b, tied;
  end if;

  -- Public privacy: no surfer_id / earliest_reviewed_at on public views.
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name in ('surfhero_public_rankings', 'surfhero_public_archives', 'surfhero_public_winners')
      and column_name in ('surfer_id', 'earliest_reviewed_at', 'email')
  ) then
    raise exception 'public SurfHero views must not expose private identifiers or review timestamps';
  end if;

  -- Unauthorized standings forge.
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  set local role authenticated;
  raised := false;
  begin
    insert into public.surfhero_monthly_standings (
      beach_id, month_start, surfer_id, eligible_minutes
    ) values (rincon, month_oct, surfer_a, 99999);
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'ordinary users must not insert standings';
  end if;

  raised := false;
  begin
    update public.surfhero_monthly_standings
    set eligible_minutes = 99999
    where surfer_id = surfer_a;
  exception when others then
    raised := true;
  end;
  -- May raise or affect 0 rows; minutes must remain 420.
  reset role;
  select eligible_minutes into minutes
  from public.surfhero_monthly_standings
  where beach_id = rincon and month_start = month_oct and surfer_id = surfer_a;
  if minutes is distinct from 300 then
    raise exception 'standings must remain unforgeable (got %)', minutes;
  end if;

  -- Late correction after archive: freeze archive, live updates.
  -- Close October after month end by temporarily moving clock via direct insert path:
  -- use service/postgres close after forcing month_end check with past month.
  -- October 2026 has ended relative to "today" (Nov 2026+ in CI / local).
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  set local role authenticated;
  perform public.close_surfhero_month(rincon, month_oct, 'HERO-14 archive test');
  reset role;

  select eligible_minutes into archived_minutes
  from public.surfhero_month_archive_entries
  where beach_id = rincon and month_start = month_oct and surfer_id = surfer_a;

  -- Reject A's second session (late correction) → live drops, archive stays.
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  set local role authenticated;
  perform public.review_surf_session_eligibility(session_a2, 'rejected', 'late correction');
  reset role;

  select eligible_minutes into live_minutes
  from public.surfhero_monthly_standings
  where beach_id = rincon and month_start = month_oct and surfer_id = surfer_a;
  -- Rejected session_a2 (180) leaves session_a1 (120).
  if live_minutes is distinct from 120 then
    raise exception 'late correction must update live standings to 120, got %', live_minutes;
  end if;

  select eligible_minutes into minutes
  from public.surfhero_month_archive_entries
  where beach_id = rincon and month_start = month_oct and surfer_id = surfer_a;
  if minutes is distinct from archived_minutes then
    raise exception 'archived winners must stay frozen after late corrections';
  end if;

  -- Closing again is idempotent.
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  set local role authenticated;
  perform public.close_surfhero_month(rincon, month_oct, 'again');
  reset role;

  select count(*) into cnt
  from public.surfhero_month_closures
  where beach_id = rincon and month_start = month_oct;
  if cnt <> 1 then
    raise exception 'month close must be idempotent';
  end if;

  -- Cannot close a future / current unfinished month (use far-future month).
  raised := false;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  set local role authenticated;
  begin
    perform public.close_surfhero_month(rincon, date '2099-01-01', 'too early');
  exception when others then
    raised := true;
  end;
  reset role;
  if not raised then
    raise exception 'cannot archive a beach-local month before it has ended';
  end if;

  -- Overlap exclusion still blocks double-counting eligible windows.
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  set local role authenticated;
  raised := false;
  begin
    insert into public.surf_sessions (
      id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
    ) values (
      session_dst, surfer_a, rincon, 'self_reported', 'surf_hours', date '2025-08-10',
      start_ts + interval '30 minutes',
      end_ts + interval '30 minutes',
      'submitted'
    );
  exception when exclusion_violation then
    raised := true;
  when others then
    raised := true;
  end;
  reset role;
  if not raised then
    raise exception 'overlapping ranking sessions must be rejected';
  end if;

  -- Public closures must not expose closed_by / notes.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'anon', true);
  set local role anon;
  raised := false;
  begin
    perform closed_by, notes from public.surfhero_month_closures limit 1;
  exception when insufficient_privilege then
    raised := true;
  when undefined_table then
    raised := true;
  when others then
    -- permission denied for relation, or column privilege
    raised := true;
  end;
  if not raised then
    -- Also treat empty privilege (0 rows due to RLS) as insufficient if columns remain selectable.
    -- Require that a direct select of private columns fails for anon.
    raise exception 'anon must not read surfhero_month_closures.closed_by/notes';
  end if;

  -- Safe public closure metadata remains readable.
  select count(*) into cnt
  from public.surfhero_public_month_closures
  where beach_id = rincon and month_start = month_oct;
  if cnt <> 1 then
    raise exception 'anon must read safe public month closures';
  end if;
  reset role;

  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  raised := false;
  begin
    perform closed_by, notes from public.surfhero_month_closures limit 1;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'ordinary authenticated users must not read closure closed_by/notes';
  end if;

  raised := false;
  begin
    perform * from public.surfhero_session_month_minutes(
      rincon,
      now() - interval '2 hours',
      now(),
      120
    );
  exception when insufficient_privilege then
    raised := true;
  when others then
    raised := true;
  end;
  if not raised then
    raise exception 'ordinary clients must not execute surfhero_session_month_minutes';
  end if;
  reset role;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'surfhero_public_month_closures'
      and column_name in ('closed_by', 'notes')
  ) then
    raise exception 'surfhero_public_month_closures must not expose closed_by/notes';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'surfhero_public_rankings'
      and column_name = 'sort_key'
  ) then
    raise exception 'public rankings must expose deterministic sort_key';
  end if;

  raise notice 'HERO-14 SurfHero monthly ranking checks passed';
end $$;
