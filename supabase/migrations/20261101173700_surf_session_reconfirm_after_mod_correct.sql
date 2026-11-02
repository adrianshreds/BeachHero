-- HERO-12 follow-up: authentic surfer confirmation + dual-role owner workflows.
-- Moderators must not rewrite confirmation fingerprints; dual-role users may
-- create/confirm their own sessions while eligibility stays review-RPC-only.

-- ---------------------------------------------------------------------------
-- Client guard: confirming before moderator; INSERT-safe dual-role handling
-- ---------------------------------------------------------------------------

create or replace function public.surf_sessions_client_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  confirming boolean := coalesce(
    nullif(current_setting('beachhero.confirming_surf_session', true), ''),
    ''
  ) = '1';
  reviewing boolean := coalesce(
    nullif(current_setting('beachhero.reviewing_surf_session', true), ''),
    ''
  ) = '1';
  evidence_changed boolean;
  status_changed boolean;
begin
  -- Review RPC / service migrations may set eligibility. Always freeze minutes.
  if reviewing or public.is_service_or_postgres() then
    if new.status = 'eligible' then
      new.eligible_minutes := public.reported_surf_minutes(new.start_at, new.end_at);
    else
      new.eligible_minutes := 0;
    end if;
    return new;
  end if;

  -- Surfer confirmation RPC (including dual-role owner+moderator) runs next.
  if confirming then
    if tg_op = 'UPDATE' and new.surfer_id is distinct from old.surfer_id then
      raise exception 'cannot reassign surf session owner';
    end if;
    if tg_op = 'UPDATE' and new.eligible_minutes is distinct from 0 then
      raise exception 'confirmation cannot award eligible minutes';
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.source is distinct from 'self_reported' then
      raise exception 'clients may only create self_reported surf sessions';
    end if;
    if new.status not in ('draft', 'submitted') then
      raise exception 'clients may only create draft or submitted surf sessions';
    end if;
    if new.reviewed_by is not null
       or new.reviewed_at is not null
       or new.review_notes is not null then
      raise exception 'clients cannot set review fields on surf sessions';
    end if;
    if new.eligible_minutes is distinct from 0 then
      raise exception 'clients cannot set eligible minutes on surf sessions';
    end if;
    if new.confirmation is distinct from 'pending'::public.surf_session_confirmation then
      raise exception 'clients must create surf sessions with pending confirmation';
    end if;
    if new.confirmed_at is not null
       or new.confirmed_beach_id is not null
       or new.confirmed_local_surf_date is not null
       or new.confirmed_start_at is not null
       or new.confirmed_end_at is not null then
      raise exception 'clients cannot set confirmation fingerprint on insert';
    end if;
    if new.status = 'submitted'
       and (extract(epoch from (new.end_at - new.start_at)) / 3600.0) > 18 then
      new.status := 'needs_review';
    end if;
    return new;
  end if;

  -- UPDATE only below.
  -- Moderators are not a blanket bypass: eligibility decisions require the RPC.
  -- Owner-moderators may still edit their own pre-review sessions under surfer rules.
  if public.is_moderator() then
    if new.eligible_minutes is distinct from old.eligible_minutes
       or new.reviewed_by is distinct from old.reviewed_by
       or new.reviewed_at is distinct from old.reviewed_at
       or new.review_notes is distinct from old.review_notes
       or (
         new.status is distinct from old.status
         and new.status in ('eligible', 'rejected', 'corrected')
       )
       or new.confirmation is distinct from old.confirmation
       or new.confirmed_at is distinct from old.confirmed_at
       or new.confirmed_beach_id is distinct from old.confirmed_beach_id
       or new.confirmed_local_surf_date is distinct from old.confirmed_local_surf_date
       or new.confirmed_start_at is distinct from old.confirmed_start_at
       or new.confirmed_end_at is distinct from old.confirmed_end_at
    then
      raise exception
        'moderators must use review_surf_session_eligibility for eligibility decisions';
    end if;

    if new.surfer_id is distinct from auth.uid()
       and (
         new.beach_id is distinct from old.beach_id
         or new.local_surf_date is distinct from old.local_surf_date
         or new.start_at is distinct from old.start_at
         or new.end_at is distinct from old.end_at
         or new.status is distinct from old.status
         or new.surfer_notes is distinct from old.surfer_notes
       ) then
      raise exception
        'moderators must use review_surf_session_eligibility for eligibility and evidence decisions';
    end if;

    if new.surfer_id is distinct from auth.uid() then
      return new;
    end if;
    -- else fall through to ordinary owner/surfer rules below
  end if;

  if new.surfer_id is distinct from old.surfer_id then
    raise exception 'cannot reassign surf session owner';
  end if;
  if new.source is distinct from old.source then
    raise exception 'clients cannot change surf session evidence source';
  end if;
  if new.purpose is distinct from old.purpose then
    raise exception 'clients cannot change surf session purpose';
  end if;
  if new.reviewed_by is distinct from old.reviewed_by
     or new.reviewed_at is distinct from old.reviewed_at
     or new.review_notes is distinct from old.review_notes then
    raise exception 'clients cannot set review fields on surf sessions';
  end if;
  if new.eligible_minutes is distinct from old.eligible_minutes then
    raise exception 'clients cannot manipulate eligible minutes';
  end if;
  if new.confirmed_beach_id is distinct from old.confirmed_beach_id
     or new.confirmed_local_surf_date is distinct from old.confirmed_local_surf_date
     or new.confirmed_start_at is distinct from old.confirmed_start_at
     or new.confirmed_end_at is distinct from old.confirmed_end_at then
    raise exception 'clients cannot forge confirmation fingerprint';
  end if;

  if new.confirmation is distinct from old.confirmation
     or new.confirmed_at is distinct from old.confirmed_at then
    raise exception 'clients must use confirm_surf_session to change confirmation';
  end if;

  -- Eligible/rejected are locked. Corrected (awaiting reconfirm) may only change
  -- via confirm_surf_session (confirming GUC above).
  if old.status in ('eligible', 'rejected') then
    if new.beach_id is distinct from old.beach_id
       or new.local_surf_date is distinct from old.local_surf_date
       or new.start_at is distinct from old.start_at
       or new.end_at is distinct from old.end_at
       or new.surfer_notes is distinct from old.surfer_notes
       or new.status is distinct from old.status then
      raise exception 'clients cannot change reviewed surf session evidence';
    end if;
    return new;
  end if;

  if old.status = 'corrected' then
    raise exception
      'moderator-corrected sessions require confirm_surf_session before further edits';
  end if;

  evidence_changed :=
    new.beach_id is distinct from old.beach_id
    or new.local_surf_date is distinct from old.local_surf_date
    or new.start_at is distinct from old.start_at
    or new.end_at is distinct from old.end_at;
  status_changed := new.status is distinct from old.status;

  -- Confirmed Yes becomes stale if evidence or status is changed outside confirm RPC.
  if old.confirmation = 'yes' and (evidence_changed or status_changed) then
    new.confirmation := 'pending';
    new.confirmed_at := null;
    new.confirmed_beach_id := null;
    new.confirmed_local_surf_date := null;
    new.confirmed_start_at := null;
    new.confirmed_end_at := null;
    new.eligible_minutes := 0;
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.review_notes := null;
    new.status := 'draft';
  elsif status_changed then
    if new.status not in ('draft', 'submitted', 'needs_review') then
      raise exception 'clients cannot mark surf sessions eligible or finally reviewed';
    end if;
    if new.status = 'submitted'
       and (extract(epoch from (new.end_at - new.start_at)) / 3600.0) > 18 then
      new.status := 'needs_review';
    end if;
  elsif new.status = 'submitted'
        and (extract(epoch from (new.end_at - new.start_at)) / 3600.0) > 18 then
    new.status := 'needs_review';
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- confirm_surf_session: allow reconfirm after moderator correction
-- ---------------------------------------------------------------------------

create or replace function public.confirm_surf_session(
  p_session_id uuid,
  p_response text,
  p_start_at timestamptz default null,
  p_end_at timestamptz default null,
  p_notes text default null
)
returns public.surf_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  sess public.surf_sessions%rowtype;
  response text := lower(trim(p_response));
  next_status public.surf_session_status;
  next_start timestamptz;
  next_end timestamptz;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  if response not in ('yes', 'no', 'skipped') then
    raise exception 'confirmation response must be yes, no, or skipped';
  end if;

  select * into sess
  from public.surf_sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'surf session not found';
  end if;

  if sess.surfer_id is distinct from auth.uid() then
    raise exception 'only the session owner can confirm surfing';
  end if;

  if sess.status in ('eligible', 'rejected') then
    raise exception 'reviewed sessions cannot be re-confirmed by the surfer';
  end if;

  -- draft/submitted/needs_review, or corrected awaiting reconfirmation
  if sess.status not in ('draft', 'submitted', 'needs_review', 'corrected') then
    raise exception 'session is not open for confirmation';
  end if;

  next_start := coalesce(p_start_at, sess.start_at);
  next_end := coalesce(p_end_at, sess.end_at);
  if next_end <= next_start then
    raise exception 'end_at must be after start_at';
  end if;

  perform set_config('beachhero.confirming_surf_session', '1', true);

  if response = 'yes' then
    next_status := 'submitted';
    if (extract(epoch from (next_end - next_start)) / 3600.0) > 18 then
      next_status := 'needs_review';
    end if;

    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      surfer_notes = coalesce(p_notes, surfer_notes),
      confirmation = 'yes',
      confirmed_at = now(),
      confirmed_beach_id = beach_id,
      confirmed_local_surf_date = local_surf_date,
      confirmed_start_at = next_start,
      confirmed_end_at = next_end,
      status = next_status,
      eligible_minutes = 0,
      reviewed_by = null,
      reviewed_at = null,
      review_notes = null
    where id = sess.id
    returning * into sess;

  elsif response = 'no' then
    update public.surf_sessions
    set
      confirmation = 'no',
      confirmed_at = now(),
      confirmed_beach_id = null,
      confirmed_local_surf_date = null,
      confirmed_start_at = null,
      confirmed_end_at = null,
      status = 'rejected',
      eligible_minutes = 0,
      surfer_notes = coalesce(p_notes, surfer_notes),
      reviewed_by = null,
      reviewed_at = null,
      review_notes = 'Surfer confirmed they did not surf (self-reported denial).'
    where id = sess.id
    returning * into sess;

  else
    update public.surf_sessions
    set
      confirmation = 'skipped',
      confirmed_at = now(),
      confirmed_beach_id = null,
      confirmed_local_surf_date = null,
      confirmed_start_at = null,
      confirmed_end_at = null,
      status = 'draft',
      eligible_minutes = 0,
      surfer_notes = coalesce(p_notes, surfer_notes),
      reviewed_by = null,
      reviewed_at = null,
      review_notes = null
    where id = sess.id
    returning * into sess;
  end if;

  perform set_config('beachhero.confirming_surf_session', '', true);
  return sess;
end;
$$;

revoke all on function public.confirm_surf_session(uuid, text, timestamptz, timestamptz, text)
  from public;
grant execute on function public.confirm_surf_session(uuid, text, timestamptz, timestamptz, text)
  to authenticated;

comment on function public.confirm_surf_session(uuid, text, timestamptz, timestamptz, text) is
  'Owner Did you surf? including reconfirm after moderator correction. Never awards eligible minutes.';

-- ---------------------------------------------------------------------------
-- review_surf_session_eligibility: no fingerprint rewrite; no times on eligible
-- ---------------------------------------------------------------------------

create or replace function public.review_surf_session_eligibility(
  p_session_id uuid,
  p_decision text,
  p_review_notes text default null,
  p_start_at timestamptz default null,
  p_end_at timestamptz default null
)
returns public.surf_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  sess public.surf_sessions%rowtype;
  decision text := lower(trim(p_decision));
  next_start timestamptz;
  next_end timestamptz;
  minutes integer;
  times_changed boolean;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  if not public.is_moderator() then
    raise exception 'only moderators can review surf session eligibility';
  end if;

  if decision not in ('eligible', 'rejected', 'needs_review', 'corrected') then
    raise exception 'decision must be eligible, rejected, needs_review, or corrected';
  end if;

  select * into sess
  from public.surf_sessions
  where id = p_session_id
  for update;

  if not found then
    raise exception 'surf session not found';
  end if;

  if sess.confirmation = 'no' and decision = 'eligible' then
    raise exception 'cannot mark eligible a session the surfer denied';
  end if;

  next_start := coalesce(p_start_at, sess.start_at);
  next_end := coalesce(p_end_at, sess.end_at);
  if next_end <= next_start then
    raise exception 'end_at must be after start_at';
  end if;

  times_changed :=
    next_start is distinct from sess.start_at
    or next_end is distinct from sess.end_at;

  if decision = 'eligible' then
    if sess.confirmation is distinct from 'yes' then
      raise exception 'only surfer-confirmed (yes) sessions may be marked eligible';
    end if;
    if sess.status not in ('submitted', 'needs_review') then
      raise exception
        'only submitted or needs_review confirmed sessions may be marked eligible';
    end if;
    if times_changed then
      raise exception
        'eligible decisions cannot change surfing times; use corrected then require surfer reconfirmation';
    end if;
    if sess.confirmed_beach_id is null
       or sess.confirmed_local_surf_date is null
       or sess.confirmed_start_at is null
       or sess.confirmed_end_at is null
       or sess.beach_id is distinct from sess.confirmed_beach_id
       or sess.local_surf_date is distinct from sess.confirmed_local_surf_date
       or sess.start_at is distinct from sess.confirmed_start_at
       or sess.end_at is distinct from sess.confirmed_end_at then
      raise exception
        'session evidence no longer matches the surfer confirmation; require reconfirmation';
    end if;
  end if;

  minutes := public.reported_surf_minutes(next_start, next_end);

  perform set_config('beachhero.reviewing_surf_session', '1', true);

  if decision = 'eligible' then
    if (extract(epoch from (next_end - next_start)) / 3600.0) > 18
       and coalesce(p_review_notes, '') = '' then
      raise exception 'unusually long sessions require review notes before eligibility';
    end if;

    -- Approve exactly the surfer-confirmed window. Never rewrite fingerprint.
    update public.surf_sessions
    set
      status = 'eligible',
      eligible_minutes = minutes,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = p_review_notes
    where id = sess.id
    returning * into sess;

  elsif decision = 'rejected' then
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      status = 'rejected',
      eligible_minutes = 0,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = coalesce(p_review_notes, review_notes)
    where id = sess.id
    returning * into sess;

  elsif decision = 'corrected' then
    -- Apply moderator times and clear surfer Yes/fingerprint until they reconfirm.
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      confirmation = 'pending',
      confirmed_at = null,
      confirmed_beach_id = null,
      confirmed_local_surf_date = null,
      confirmed_start_at = null,
      confirmed_end_at = null,
      status = 'corrected',
      eligible_minutes = 0,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = coalesce(p_review_notes, 'Moderator corrected session times.')
    where id = sess.id
    returning * into sess;

  else
    -- needs_review: optional time change also clears confirmation authenticity.
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      confirmation = case
        when times_changed then 'pending'::public.surf_session_confirmation
        else confirmation
      end,
      confirmed_at = case when times_changed then null else confirmed_at end,
      confirmed_beach_id = case when times_changed then null else confirmed_beach_id end,
      confirmed_local_surf_date = case
        when times_changed then null else confirmed_local_surf_date
      end,
      confirmed_start_at = case when times_changed then null else confirmed_start_at end,
      confirmed_end_at = case when times_changed then null else confirmed_end_at end,
      status = 'needs_review',
      eligible_minutes = 0,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = coalesce(p_review_notes, review_notes)
    where id = sess.id
    returning * into sess;
  end if;

  perform set_config('beachhero.reviewing_surf_session', '', true);

  insert into public.moderation_actions (
    moderator_id, action_type, target_table, target_id, notes
  ) values (
    auth.uid(),
    'surf_session_' || decision,
    'surf_sessions',
    sess.id,
    p_review_notes
  );

  return sess;
end;
$$;

revoke all on function public.review_surf_session_eligibility(uuid, text, text, timestamptz, timestamptz)
  from public;
grant execute on function public.review_surf_session_eligibility(uuid, text, text, timestamptz, timestamptz)
  to authenticated;

comment on function public.review_surf_session_eligibility(uuid, text, text, timestamptz, timestamptz) is
  'Moderator review RPC. Eligible cannot change times; corrected clears surfer Yes until reconfirm. Never rewrites confirmation fingerprint as surfer Yes.';

-- ---------------------------------------------------------------------------
-- Audit: prefer eligibility_corrected when moderator clears Yes via correction
-- ---------------------------------------------------------------------------

create or replace function public.surf_sessions_write_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  event text;
  before_json jsonb;
  after_json jsonb;
begin
  after_json := jsonb_build_object(
    'beach_id', new.beach_id,
    'local_surf_date', new.local_surf_date,
    'start_at', new.start_at,
    'end_at', new.end_at,
    'status', new.status,
    'source', new.source,
    'purpose', new.purpose,
    'duration_anomaly', new.duration_anomaly,
    'confirmation', new.confirmation,
    'eligible_minutes', new.eligible_minutes
  );

  if tg_op = 'INSERT' then
    event := case
      when new.status = 'draft' then 'draft_created'
      when new.status in ('submitted', 'needs_review') then 'submitted'
      else 'created'
    end;
    insert into public.session_audit_events (
      surf_session_id, actor_id, event_type, before_state, after_state
    ) values (
      new.id, actor, event, null, after_json
    );
    return new;
  end if;

  before_json := jsonb_build_object(
    'beach_id', old.beach_id,
    'local_surf_date', old.local_surf_date,
    'start_at', old.start_at,
    'end_at', old.end_at,
    'status', old.status,
    'source', old.source,
    'purpose', old.purpose,
    'duration_anomaly', old.duration_anomaly,
    'confirmation', old.confirmation,
    'eligible_minutes', old.eligible_minutes
  );

  if new.status is distinct from old.status and new.status = 'corrected' then
    event := 'eligibility_corrected';
  elsif old.confirmation = 'yes'
     and new.confirmation = 'pending'
     and (
       new.beach_id is distinct from old.beach_id
       or new.local_surf_date is distinct from old.local_surf_date
       or new.start_at is distinct from old.start_at
       or new.end_at is distinct from old.end_at
       or new.status is distinct from old.status
     ) then
    event := 'confirmation_invalidated';
  elsif new.confirmation is distinct from old.confirmation then
    event := case new.confirmation
      when 'yes' then 'confirmation_yes'
      when 'no' then 'confirmation_no'
      when 'skipped' then 'confirmation_skipped'
      else 'confirmation_changed'
    end;
  elsif new.status is distinct from old.status
        and new.status = 'eligible' then
    event := 'eligibility_approved';
  elsif new.status is distinct from old.status
        and new.status = 'rejected'
        and old.confirmation is distinct from 'no' then
    event := 'eligibility_rejected';
  elsif new.status is distinct from old.status then
    event := 'status_changed';
  elsif new.beach_id is distinct from old.beach_id
     or new.local_surf_date is distinct from old.local_surf_date
     or new.start_at is distinct from old.start_at
     or new.end_at is distinct from old.end_at
     or new.surfer_notes is distinct from old.surfer_notes then
    event := 'corrected';
  else
    return new;
  end if;

  insert into public.session_audit_events (
    surf_session_id, actor_id, event_type, before_state, after_state
  ) values (
    new.id, actor, event, before_json, after_json
  );

  return new;
end;
$$;
