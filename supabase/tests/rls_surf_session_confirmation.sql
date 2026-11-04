-- HERO-12: confirmation + eligibility transitions and negatives.
--
--   PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
--     -v ON_ERROR_STOP=1 -f supabase/tests/rls_surf_session_confirmation.sql

create extension if not exists pgcrypto;

do $$
declare
  surfer_a uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c201';
  surfer_b uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c202';
  mod_a uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c203';
  dual_a uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c204';
  v_beach_id uuid;
  beach_tz text;
  session_yes uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c211';
  session_no uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c212';
  session_skip uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c213';
  session_other uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c214';
  session_long uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c215';
  session_reconfirm uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c216';
  session_dual uuid := 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c217';
  start_ts timestamptz;
  end_ts timestamptz;
  long_end timestamptz;
  local_date date;
  cnt integer;
  raised boolean;
  audit_cnt integer;
  minutes integer;
  row_status text;
  row_confirm text;
  row_eligible integer;
  anomaly_flag boolean;
begin
  select id, timezone into v_beach_id, beach_tz
  from public.beaches where slug = 'rincon';
  if v_beach_id is null then
    raise exception 'seed beach rincon missing';
  end if;

  delete from public.moderation_actions
  where target_id in (
    session_yes, session_no, session_skip, session_other, session_long,
    session_reconfirm, session_dual
  );
  delete from public.session_audit_events
  where surf_session_id in (
    session_yes, session_no, session_skip, session_other, session_long,
    session_reconfirm, session_dual
  );
  delete from public.surf_sessions
  where id in (
    session_yes, session_no, session_skip, session_other, session_long,
    session_reconfirm, session_dual
  ) or surfer_id in (surfer_a, surfer_b, mod_a, dual_a);
  delete from public.user_roles where user_id in (surfer_a, surfer_b, mod_a, dual_a);
  delete from auth.users where id in (surfer_a, surfer_b, mod_a, dual_a);

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at
  ) values
    (
      surfer_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero12-a@example.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"display_name":"Hero12 A"}'::jsonb, now(), now()
    ),
    (
      surfer_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero12-b@example.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"display_name":"Hero12 B"}'::jsonb, now(), now()
    ),
    (
      mod_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero12-mod@example.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"display_name":"Hero12 Mod"}'::jsonb, now(), now()
    ),
    (
      dual_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'hero12-dual@example.test', crypt('x', gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"display_name":"Hero12 Dual"}'::jsonb, now(), now()
    );

  insert into public.user_roles (user_id, role) values
    (surfer_a, 'surfer'),
    (surfer_b, 'surfer'),
    (mod_a, 'moderator'),
    (mod_a, 'surfer'),
    (dual_a, 'surfer'),
    (dual_a, 'moderator')
  on conflict do nothing;

  -- HERO-19: SQL fixtures are treated as pilot-confirmed adults.
  update public.profiles
  set adult_confirmed_at = now()
  where id in (surfer_a, surfer_b, mod_a, dual_a)
    and adult_confirmed_at is null;

  local_date := date '2026-10-20';
  start_ts := (local_date::text || ' 08:00:00')::timestamp at time zone beach_tz;
  end_ts := (local_date::text || ' 10:00:00')::timestamp at time zone beach_tz;
  long_end := start_ts + interval '20 hours';

  -- Surfer A creates drafts.
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values
    (session_yes, surfer_a, v_beach_id, 'self_reported', 'surf_hours', local_date, start_ts, end_ts, 'draft'),
    (session_no, surfer_a, v_beach_id, 'self_reported', 'surf_hours', local_date,
      start_ts + interval '3 hours', end_ts + interval '3 hours', 'draft'),
    (session_skip, surfer_a, v_beach_id, 'self_reported', 'surf_hours', local_date,
      start_ts + interval '6 hours', end_ts + interval '6 hours', 'draft'),
    (session_long, surfer_a, v_beach_id, 'self_reported', 'surf_hours',
      (local_date + 2),
      start_ts + interval '2 days',
      long_end + interval '2 days',
      'draft');

  -- Yes confirmation submits and audits.
  perform public.confirm_surf_session(session_yes, 'yes', start_ts, end_ts, 'real water time');
  select status::text, confirmation::text, eligible_minutes
    into row_status, row_confirm, row_eligible
  from public.surf_sessions where id = session_yes;
  if row_status <> 'submitted' or row_confirm <> 'yes' or row_eligible <> 0 then
    raise exception 'yes confirmation must submit with zero eligible minutes';
  end if;

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_yes and event_type = 'confirmation_yes';
  if audit_cnt < 1 then
    raise exception 'yes confirmation must write confirmation_yes audit event';
  end if;

  -- Surfer cannot self-mark eligible after confirming yes.
  raised := false;
  begin
    update public.surf_sessions
    set status = 'eligible', eligible_minutes = 120
    where id = session_yes;
  exception when others then
    raised := true;
  end;
  if not raised then
    -- RLS/with-check may zero-update; verify state unchanged.
    select status::text, eligible_minutes into row_status, row_eligible
    from public.surf_sessions where id = session_yes;
    if row_status = 'eligible' or row_eligible <> 0 then
      raise exception 'surfer must not self-approve eligibility or set eligible minutes';
    end if;
  end if;

  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_yes;
  if row_status = 'eligible' or row_eligible <> 0 then
    raise exception 'surfer must not self-approve eligibility or set eligible minutes';
  end if;

  -- Confirmed Yes becomes stale if evidence is edited outside confirm RPC.
  update public.surf_sessions
  set end_at = end_ts + interval '45 minutes'
  where id = session_yes;
  select status::text, confirmation::text, eligible_minutes
    into row_status, row_confirm, row_eligible
  from public.surf_sessions where id = session_yes;
  if row_status <> 'draft' or row_confirm <> 'pending' or row_eligible <> 0 then
    raise exception 'evidence edits after Yes must invalidate confirmation back to draft/pending';
  end if;

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_yes and event_type = 'confirmation_invalidated';
  if audit_cnt < 1 then
    raise exception 'invalidating stale confirmation must audit confirmation_invalidated';
  end if;

  -- Moderator must not approve a draft with stale/cleared confirmation.
  reset role;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    perform public.review_surf_session_eligibility(
      session_yes, 'eligible', 'stale draft should fail'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'moderator must not approve draft/stale confirmation sessions';
  end if;

  -- Surfer reconfirms corrected hours; then eligibility may proceed.
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.confirm_surf_session(
    session_yes, 'yes', start_ts, end_ts + interval '45 minutes', 'reconfirmed'
  );
  select status::text, confirmation::text into row_status, row_confirm
  from public.surf_sessions where id = session_yes;
  if row_status <> 'submitted' or row_confirm <> 'yes' then
    raise exception 'reconfirmation after correction must restore submitted Yes';
  end if;

  -- No confirmation denies without awarding hours.
  perform public.confirm_surf_session(session_no, 'no');
  select status::text, confirmation::text, eligible_minutes
    into row_status, row_confirm, row_eligible
  from public.surf_sessions where id = session_no;
  if row_status <> 'rejected' or row_confirm <> 'no' or row_eligible <> 0 then
    raise exception 'no confirmation must reject with zero eligible minutes';
  end if;

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_no and event_type = 'confirmation_no';
  if audit_cnt < 1 then
    raise exception 'no confirmation must write confirmation_no audit event';
  end if;

  -- Skipped stays draft.
  perform public.confirm_surf_session(session_skip, 'skipped');
  select status::text, confirmation::text into row_status, row_confirm
  from public.surf_sessions where id = session_skip;
  if row_status <> 'draft' or row_confirm <> 'skipped' then
    raise exception 'skipped confirmation must keep a private draft';
  end if;

  -- Long yes → needs_review, still zero eligible.
  perform public.confirm_surf_session(
    session_long,
    'yes',
    start_ts + interval '2 days',
    long_end + interval '2 days',
    null
  );
  select status::text, eligible_minutes, duration_anomaly
    into row_status, row_eligible, anomaly_flag
  from public.surf_sessions where id = session_long;
  if row_status <> 'needs_review' or row_eligible <> 0 or anomaly_flag is not true then
    raise exception 'long confirmation must needs_review with anomaly and zero eligible minutes';
  end if;

  -- Surfer B private session: A cannot read.
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_b::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    session_other, surfer_b, v_beach_id, 'self_reported', 'surf_hours',
    local_date + 1, start_ts + interval '1 day', end_ts + interval '1 day', 'draft'
  );

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  select count(*) into cnt from public.surf_sessions where id = session_other;
  if cnt <> 0 then
    raise exception 'other surfer must not read private sessions';
  end if;

  raised := false;
  begin
    perform public.confirm_surf_session(session_other, 'yes');
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'surfer must not confirm another surfer private session';
  end if;

  raised := false;
  begin
    perform public.review_surf_session_eligibility(session_yes, 'eligible', 'self approve');
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'surfer must not call moderator eligibility review';
  end if;

  -- Moderator approves confirmed yes → eligible minutes frozen server-side.
  reset role;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.review_surf_session_eligibility(
    session_yes, 'eligible', 'looks legitimate', null, null
  );
  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_yes;
  minutes := public.reported_surf_minutes(start_ts, end_ts + interval '45 minutes');
  if row_status <> 'eligible' or row_eligible <> minutes then
    raise exception 'moderator approve must freeze reported minutes as eligible (%)', minutes;
  end if;

  -- Moderator cannot bypass the review RPC with a direct eligible_minutes write.
  raised := false;
  begin
    update public.surf_sessions
    set status = 'eligible', eligible_minutes = 999999
    where id = session_skip;
  exception when others then
    raised := true;
  end;
  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_skip;
  if not raised and (row_status = 'eligible' or row_eligible = 999999) then
    raise exception 'moderator must not directly set eligible status or eligible minutes';
  end if;
  if row_status = 'eligible' or row_eligible <> 0 then
    raise exception 'moderator must not directly set eligible status or eligible minutes';
  end if;

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_yes and event_type = 'eligibility_approved';
  if audit_cnt < 1 then
    raise exception 'eligibility approval must audit';
  end if;

  -- Surfer cannot change reviewed evidence.
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    update public.surf_sessions
    set end_at = end_at + interval '30 minutes'
    where id = session_yes;
  exception when others then
    raised := true;
  end;
  get diagnostics cnt = row_count;
  if not raised and cnt > 0 then
    raise exception 'surfer must not change reviewed session evidence';
  end if;

  select eligible_minutes into row_eligible
  from public.surf_sessions where id = session_yes;
  if row_eligible <> minutes then
    raise exception 'eligible minutes must remain frozen after failed surfer tamper';
  end if;

  -- Denied session cannot be marked eligible.
  reset role;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    perform public.review_surf_session_eligibility(session_no, 'eligible', 'should fail');
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'moderator must not mark surfer-denied sessions eligible';
  end if;

  -- Long session requires notes before eligible.
  raised := false;
  begin
    perform public.review_surf_session_eligibility(session_long, 'eligible', null);
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'unusually long sessions require review notes before eligibility';
  end if;

  perform public.review_surf_session_eligibility(
    session_long, 'eligible', 'verified long session with notes', null, null
  );
  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_long;
  if row_status <> 'eligible'
     or row_eligible <> public.reported_surf_minutes(
       start_ts + interval '2 days',
       long_end + interval '2 days'
     )
  then
    raise exception 'long session with notes may be eligible without artificial cap';
  end if;

  -- Corrected decision clears Yes/fingerprint; no eligible until surfer reconfirms.
  perform public.review_surf_session_eligibility(
    session_skip, 'corrected', 'times adjusted', start_ts + interval '6 hours 15 minutes', end_ts + interval '6 hours'
  );
  select status::text, confirmation::text, eligible_minutes
    into row_status, row_confirm, row_eligible
  from public.surf_sessions where id = session_skip;
  if row_status <> 'corrected' or row_confirm <> 'pending' or row_eligible <> 0 then
    raise exception 'moderator correction must clear confirmation pending with zero eligible minutes';
  end if;

  raised := false;
  begin
    perform public.review_surf_session_eligibility(session_skip, 'eligible', 'no');
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'only surfer-confirmed yes sessions may be marked eligible';
  end if;

  -- Fresh submitted Yes: eligible cannot change times; corrected requires reconfirm.
  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    session_reconfirm, surfer_a, v_beach_id, 'self_reported', 'surf_hours',
    local_date + 3,
    start_ts + interval '3 days',
    end_ts + interval '3 days',
    'draft'
  );
  perform public.confirm_surf_session(
    session_reconfirm, 'yes', start_ts + interval '3 days', end_ts + interval '3 days', null
  );

  reset role;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  raised := false;
  begin
    perform public.review_surf_session_eligibility(
      session_reconfirm,
      'eligible',
      'direct time change on eligible must fail',
      start_ts + interval '3 days',
      end_ts + interval '3 days 30 minutes'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'eligible decisions must not change surfing times';
  end if;

  perform public.review_surf_session_eligibility(
    session_reconfirm,
    'corrected',
    'moderator adjusted window',
    start_ts + interval '3 days 15 minutes',
    end_ts + interval '3 days'
  );
  select status::text, confirmation::text into row_status, row_confirm
  from public.surf_sessions where id = session_reconfirm;
  if row_status <> 'corrected' or row_confirm <> 'pending' then
    raise exception 'correction must require surfer reconfirmation';
  end if;

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_reconfirm and event_type = 'eligibility_corrected';
  if audit_cnt < 1 then
    raise exception 'moderator correction must audit eligibility_corrected';
  end if;

  raised := false;
  begin
    perform public.review_surf_session_eligibility(
      session_reconfirm, 'eligible', 'without reconfirm must fail'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'corrected sessions must not become eligible without surfer reconfirmation';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', surfer_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.confirm_surf_session(
    session_reconfirm,
    'yes',
    start_ts + interval '3 days 15 minutes',
    end_ts + interval '3 days',
    'reconfirmed moderator window'
  );
  select status::text, confirmation::text into row_status, row_confirm
  from public.surf_sessions where id = session_reconfirm;
  if row_status <> 'submitted' or row_confirm <> 'yes' then
    raise exception 'surfer reconfirm after correction must restore submitted Yes';
  end if;

  select count(*) into audit_cnt
  from public.session_audit_events
  where surf_session_id = session_reconfirm and event_type = 'confirmation_yes';
  if audit_cnt < 1 then
    raise exception 'reconfirmation must audit confirmation_yes';
  end if;

  reset role;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.review_surf_session_eligibility(
    session_reconfirm, 'eligible', 'after fresh confirmation'
  );
  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_reconfirm;
  minutes := public.reported_surf_minutes(
    start_ts + interval '3 days 15 minutes',
    end_ts + interval '3 days'
  );
  if row_status <> 'eligible' or row_eligible <> minutes then
    raise exception 'eligible after reconfirm must freeze surfer-confirmed minutes';
  end if;

  -- Dual-role owner can insert + confirm; cannot forge eligible minutes.
  reset role;
  perform set_config('request.jwt.claim.sub', dual_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  insert into public.surf_sessions (
    id, surfer_id, beach_id, source, purpose, local_surf_date, start_at, end_at, status
  ) values (
    session_dual, dual_a, v_beach_id, 'self_reported', 'surf_hours',
    local_date + 4,
    start_ts + interval '4 days',
    end_ts + interval '4 days',
    'draft'
  );
  perform public.confirm_surf_session(
    session_dual, 'yes', start_ts + interval '4 days', end_ts + interval '4 days', null
  );
  select status::text, confirmation::text into row_status, row_confirm
  from public.surf_sessions where id = session_dual;
  if row_status <> 'submitted' or row_confirm <> 'yes' then
    raise exception 'dual-role owner must be able to confirm their own session';
  end if;

  raised := false;
  begin
    update public.surf_sessions
    set status = 'eligible', eligible_minutes = 999999
    where id = session_dual;
  exception when others then
    raised := true;
  end;
  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_dual;
  if not raised and (row_status = 'eligible' or row_eligible = 999999) then
    raise exception 'dual-role owner must not directly forge eligible minutes';
  end if;
  if row_status = 'eligible' or row_eligible <> 0 then
    raise exception 'dual-role owner must not directly forge eligible minutes';
  end if;

  -- Dual-role owner cannot self-review via the eligibility RPC.
  raised := false;
  begin
    perform public.review_surf_session_eligibility(
      session_dual, 'eligible', 'self-review must fail'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'dual-role owner must not self-review eligibility';
  end if;

  raised := false;
  begin
    perform public.review_surf_session_eligibility(
      session_dual, 'rejected', 'self-reject must fail'
    );
  exception when others then
    raised := true;
  end;
  if not raised then
    raise exception 'dual-role owner must not self-review rejection';
  end if;

  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_dual;
  if row_status <> 'submitted' or row_eligible <> 0 then
    raise exception 'failed self-review must leave session submitted with zero eligible minutes';
  end if;

  -- A different moderator can approve after Yes.
  reset role;
  perform set_config('request.jwt.claim.sub', mod_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;

  perform public.review_surf_session_eligibility(
    session_dual, 'eligible', 'independent moderator approval'
  );
  select status::text, eligible_minutes into row_status, row_eligible
  from public.surf_sessions where id = session_dual;
  minutes := public.reported_surf_minutes(
    start_ts + interval '4 days',
    end_ts + interval '4 days'
  );
  if row_status <> 'eligible' or row_eligible <> minutes then
    raise exception 'different moderator must be able to approve dual-role owner sessions';
  end if;

  raise notice 'rls_surf_session_confirmation passed';
end;
$$;
