-- HERO-13: manual surf session logging, audit trail, and discovery link.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls_surf_session_manual.sql

create extension if not exists pgcrypto;

do $$
declare
  surfer_a uuid := 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c101';
  surfer_b uuid := 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c102';
  v_beach_id uuid;
  beach_tz text;
  session_draft uuid := 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c111';
  session_other uuid := 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c112';
  discovery_id uuid := 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c121';
  linked_id uuid;
  start_ts timestamptz;
  end_ts timestamptz;
  local_date date;
  cnt integer;
  raised boolean;
  audit_cnt integer;
begin
  select id, timezone into v_beach_id, beach_tz
  from public.beaches where slug = 'rincon';
  if v_beach_id is null then
    raise exception 'seed beach rincon missing';
  end if;

  delete from public.session_audit_events
  where surf_session_id in (session_draft, session_other);
  delete from public.surf_sessions where surfer_id in (surfer_a, surfer_b);
  delete from public.footage_search_requests where surfer_id in (surfer_a, surfer_b);
  delete from public.user_roles where user_id in (surfer_a, surfer_b);
  delete from auth.users where id in (surfer_a, surfer_b);

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (
      surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero13-a@example.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"display_name":"Hero13 A"}'::jsonb, now(), now()
    ),
    (
      surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero13-b@example.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"display_name":"Hero13 B"}'::jsonb, now(), now()
    );

  insert into public.user_roles (user_id, role) values
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (surfer_a, surfer_b)
    and adult_confirmed_at is null;

  -- Build beach-local morning window for a fixed date.
  local_date := date '2026-10-10';
  start_ts := (local_date::text || ' 08:00:00')::timestamp at time zone beach_tz;
  end_ts := (local_date::text || ' 10:00:00')::timestamp at time zone beach_tz;

  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    session_draft, surfer_a, v_beach_id, 'self_reported', 'surf_hours',
    local_date, start_ts, end_ts, 'draft'
  );

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_draft and event_type = 'draft_created';
  if audit_cnt <> 1 then
    raise exception 'creating a draft must write draft_created audit event';
  end if;

  update public.surf_sessions
  set status = 'submitted'
  where id = session_draft;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'owner should submit their own draft';
  end if;

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_draft and event_type = 'status_changed';
  if audit_cnt < 1 then
    raise exception 'submit must write status_changed audit event';
  end if;

  raised := false;
  begin
    update public.surf_sessions
    set status = 'eligible'
    where id = session_draft;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'surfer must not self-mark session eligible';
  end if;

  raised := false;
  begin
    insert into public.surf_sessions (
      surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
    ) values (
      surfer_a, v_beach_id, 'self_reported', 'surf_hours',
      local_date,
      start_ts + interval '30 minutes',
      end_ts + interval '30 minutes',
      'submitted'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'overlapping submitted sessions must be rejected';
  end if;

  -- Wrong local_surf_date vs beach timezone must fail.
  raised := false;
  begin
    insert into public.surf_sessions (
      surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
    ) values (
      surfer_a, v_beach_id, 'self_reported', 'surf_hours',
      local_date + 5,
      start_ts + interval '2 days',
      end_ts + interval '2 days',
      'draft'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'local_surf_date must match beach-local start date';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.surf_sessions where id = session_draft;
  if cnt <> 0 then
    raise exception 'other surfer must not read private sessions';
  end if;

  raised := false;
  begin
    update public.surf_sessions
    set surfer_notes = 'hijack'
    where id = session_draft;
  exception when others then
    raised := true;
  end;
  get diagnostics cnt = row_count;
  if not raised and cnt <> 0 then
    raise exception 'other surfer must not update private sessions';
  end if;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    session_other, surfer_b, v_beach_id, 'self_reported', 'surf_hours',
    local_date,
    start_ts + interval '4 hours',
    end_ts + interval '4 hours',
    'draft'
  );

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    discovery_id, surfer_a, v_beach_id, 'self_reported', 'media_discovery',
    local_date + 3,
    start_ts + interval '3 days',
    end_ts + interval '3 days',
    now(), 'submitted'
  );

  linked_id := public.link_discovery_to_surf_session(discovery_id, false);
  if linked_id is null then
    raise exception 'link_discovery_to_surf_session should create a draft session';
  end if;

  select count(*) into cnt
  from public.footage_search_requests
  where id = discovery_id and surf_session_id = linked_id;
  if cnt <> 1 then
    raise exception 'discovery request must link to the created SurfHero session';
  end if;

  select count(*) into cnt
  from public.surf_sessions
  where id = linked_id and purpose = 'surf_hours' and source = 'self_reported' and status = 'draft';
  if cnt <> 1 then
    raise exception 'linked session must remain self_reported surf_hours draft';
  end if;

  -- Second call reuses the same session (dedupe).
  if public.link_discovery_to_surf_session(discovery_id, true) is distinct from linked_id then
    raise exception 'relinking discovery must reuse existing surf session';
  end if;

  -- Direct client rebind of an already-linked discovery must fail.
  raised := false;
  begin
    update public.footage_search_requests
    set surf_session_id = session_draft
    where id = discovery_id;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'owner must not rebind an already-linked discovery request';
  end if;

  -- Fresh discovery for attach negatives.
  insert into public.footage_search_requests (
    id, surfer_id, beach_id, source, purpose, local_surf_date,
    approx_start_at, approx_end_at, consent_at, status
  ) values (
    'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c122', surfer_a, v_beach_id, 'self_reported', 'media_discovery',
    local_date + 7,
    start_ts + interval '7 days',
    end_ts + interval '7 days',
    now(), 'submitted'
  );

  -- Cross-account attach must fail (surfer_a cannot attach surfer_b session).
  raised := false;
  begin
    perform public.attach_surf_session_to_discovery(
      'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c122',
      session_other
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'attach_surf_session_to_discovery must reject foreign sessions';
  end if;

  raised := false;
  begin
    perform public.attach_surf_session_to_discovery(
      'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c122',
      session_draft
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'attach must reject mismatched beach/date between discovery and session';
  end if;

  -- Direct UPDATE of surf_session_id without RPC must fail for ordinary clients.
  raised := false;
  begin
    update public.footage_search_requests
    set surf_session_id = session_draft
    where id = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c122';
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'clients must not set discovery surf_session_id outside validated RPC';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    perform public.link_discovery_to_surf_session(discovery_id, false);
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'other surfer must not link a foreign discovery request';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  -- Lifetime consistency: linked discovery beach/date cannot drift alone.
  raised := false;
  begin
    update public.footage_search_requests
    set local_surf_date = local_date + 1
    where id = discovery_id;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'linked discovery beach/date drift must be rejected';
  end if;

  raised := false;
  begin
    update public.surf_sessions
    set local_surf_date = local_date + 1
    where id = linked_id;
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'linked surf session beach/date drift must be rejected';
  end if;

  -- Times-only correction on linked session remains allowed.
  update public.surf_sessions
  set
    start_at = start_ts + interval '3 days 30 minutes',
    end_at = end_ts + interval '3 days 30 minutes',
    surfer_notes = 'time-only tweak'
  where id = linked_id;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'linked session time-only edits should remain allowed';
  end if;

  -- Atomic linked correction keeps both records aligned.
  perform public.correct_linked_discovery_session(
    linked_id,
    v_beach_id,
    local_date + 4,
    start_ts + interval '4 days',
    end_ts + interval '4 days',
    'atomic linked correction',
    false
  );

  select count(*) into cnt
  from public.surf_sessions s
  join public.footage_search_requests f on f.surf_session_id = s.id
  where s.id = linked_id
    and s.local_surf_date = local_date + 4
    and f.local_surf_date = local_date + 4
    and f.beach_id = s.beach_id;
  if cnt <> 1 then
    raise exception 'correct_linked_discovery_session must keep beach/date aligned';
  end if;

  -- Deleting a linked draft clears the discovery link without leaving a dangling FK.
  delete from public.surf_sessions where id = linked_id;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'owner should delete linked draft sessions';
  end if;

  select count(*) into cnt
  from public.footage_search_requests
  where id = discovery_id and surf_session_id is null;
  if cnt <> 1 then
    raise exception 'deleting linked draft must clear discovery surf_session_id';
  end if;

  -- Unlinked draft edits remain allowed for the other surfer.
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  update public.surf_sessions
  set
    local_surf_date = ((start_ts + interval '5 hours') at time zone beach_tz)::date,
    start_at = start_ts + interval '5 hours',
    end_at = end_ts + interval '5 hours',
    surfer_notes = 'unlinked draft ok'
  where id = session_other;
  get diagnostics cnt = row_count;
  if cnt <> 1 then
    raise exception 'unlinked draft edits must still work';
  end if;

  reset role;
  raise notice 'HERO-13 manual surf session checks passed';
end;
$$;
