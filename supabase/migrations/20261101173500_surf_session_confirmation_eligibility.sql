-- HERO-12: surfer confirmation (Did you surf?) + moderator eligibility decisions.
-- Server-side eligible minutes; no artificial hour caps; DB-enforced transitions.

-- ---------------------------------------------------------------------------
-- Confirmation enum + session columns
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_type where typname = 'surf_session_confirmation'
  ) then
    create type public.surf_session_confirmation as enum (
      'pending',
      'yes',
      'no',
      'skipped'
    );
  end if;
end;
$$;

alter table public.surf_sessions
  add column if not exists confirmation public.surf_session_confirmation
    not null default 'pending';

alter table public.surf_sessions
  add column if not exists confirmed_at timestamptz;

alter table public.surf_sessions
  add column if not exists eligible_minutes integer not null default 0;

alter table public.surf_sessions
  drop constraint if exists surf_sessions_eligible_minutes_nonneg;
alter table public.surf_sessions
  add constraint surf_sessions_eligible_minutes_nonneg
  check (eligible_minutes >= 0);

alter table public.surf_sessions
  drop constraint if exists surf_sessions_eligible_minutes_status;
alter table public.surf_sessions
  add constraint surf_sessions_eligible_minutes_status
  check (
    (status = 'eligible' and eligible_minutes >= 0)
    or (status is distinct from 'eligible' and eligible_minutes = 0)
  );

comment on column public.surf_sessions.confirmation is
  'Surfer answer to Did you surf? pending/yes/no/skipped. Not GPS proof.';
comment on column public.surf_sessions.eligible_minutes is
  'Frozen SurfHero-eligible minutes set only by moderator approval. Zero unless status=eligible.';

create index if not exists surf_sessions_confirmation_idx
  on public.surf_sessions (confirmation, status);

create index if not exists surf_sessions_review_queue_idx
  on public.surf_sessions (status, confirmed_at desc)
  where status in ('submitted', 'needs_review');

-- ---------------------------------------------------------------------------
-- Reported duration helper (server-side; no arbitrary cap)
-- ---------------------------------------------------------------------------

create or replace function public.reported_surf_minutes(
  p_start_at timestamptz,
  p_end_at timestamptz
)
returns integer
language sql
immutable
as $$
  select greatest(
    0,
    (extract(epoch from (p_end_at - p_start_at)) / 60.0)::integer
  );
$$;

comment on function public.reported_surf_minutes(timestamptz, timestamptz) is
  'Server-computed reported surfing duration in whole minutes. No artificial cap.';

-- ---------------------------------------------------------------------------
-- Extend client guard: block eligible_minutes + confirmation forgery;
-- allow confirmation RPCs via session GUC.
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
begin
  if public.is_trusted_reviewer() or reviewing then
    return new;
  end if;

  -- Surfer confirmation RPC may set confirmation / denied status / denial notes.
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
    if new.confirmed_at is not null then
      raise exception 'clients cannot set confirmed_at on insert';
    end if;
    if new.status = 'submitted'
       and (extract(epoch from (new.end_at - new.start_at)) / 3600.0) > 18 then
      new.status := 'needs_review';
    end if;
    return new;
  end if;

  -- UPDATE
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

  if new.confirmation is distinct from old.confirmation
     or new.confirmed_at is distinct from old.confirmed_at then
    raise exception 'clients must use confirm_surf_session to change confirmation';
  end if;

  if new.status is distinct from old.status then
    if old.status in ('eligible', 'rejected', 'corrected') then
      raise exception 'clients cannot alter reviewed surf session status';
    end if;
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

  -- After final review, owners cannot change evidence times/beach/date.
  if old.status in ('eligible', 'rejected', 'corrected') then
    if new.beach_id is distinct from old.beach_id
       or new.local_surf_date is distinct from old.local_surf_date
       or new.start_at is distinct from old.start_at
       or new.end_at is distinct from old.end_at
       or new.surfer_notes is distinct from old.surfer_notes then
      raise exception 'clients cannot change reviewed surf session evidence';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists surf_sessions_client_guard on public.surf_sessions;
create trigger surf_sessions_client_guard
  before insert or update on public.surf_sessions
  for each row execute function public.surf_sessions_client_guard();

-- Keep owner update policy from writing review/eligible fields.
drop policy if exists surf_sessions_owner_update on public.surf_sessions;
create policy surf_sessions_owner_update
  on public.surf_sessions for update
  using (surfer_id = auth.uid() or public.is_moderator())
  with check (
    public.is_moderator()
    or (
      surfer_id = auth.uid()
      and source = 'self_reported'
      and purpose = 'surf_hours'
      and status in ('draft', 'submitted', 'needs_review')
      and reviewed_by is null
      and reviewed_at is null
      and eligible_minutes = 0
    )
  );

-- ---------------------------------------------------------------------------
-- Audit: include confirmation + eligible_minutes; richer event types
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

  if new.confirmation is distinct from old.confirmation then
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
  elsif new.status is distinct from old.status
        and new.status = 'corrected' then
    event := 'eligibility_corrected';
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

-- ---------------------------------------------------------------------------
-- Surfer: Did you surf? Yes / No / Skip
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

  if sess.status in ('eligible', 'rejected', 'corrected') then
    raise exception 'reviewed sessions cannot be re-confirmed by the surfer';
  end if;

  if sess.status not in ('draft', 'submitted', 'needs_review') then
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
      status = next_status,
      eligible_minutes = 0,
      reviewed_by = null,
      reviewed_at = null,
      review_notes = null
    where id = sess.id
    returning * into sess;

  elsif response = 'no' then
    -- Denied: surfer states they did not surf. Not SurfHero-eligible.
    update public.surf_sessions
    set
      confirmation = 'no',
      confirmed_at = now(),
      status = 'rejected',
      eligible_minutes = 0,
      surfer_notes = coalesce(p_notes, surfer_notes),
      reviewed_by = null,
      reviewed_at = null,
      review_notes = 'Surfer confirmed they did not surf (self-reported denial).'
    where id = sess.id
    returning * into sess;

  else
    -- skipped: defer confirmation; keep private draft.
    update public.surf_sessions
    set
      confirmation = 'skipped',
      confirmed_at = now(),
      status = 'draft',
      eligible_minutes = 0,
      surfer_notes = coalesce(p_notes, surfer_notes)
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
  'Owner Did you surf? workflow: yes submits self-reported times; no denies; skipped defers. Never awards eligible minutes.';

-- ---------------------------------------------------------------------------
-- Moderator: eligibility decision (approve / reject / correct / re-queue)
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

  if decision = 'eligible' and sess.confirmation is distinct from 'yes' then
    raise exception 'only surfer-confirmed (yes) sessions may be marked eligible';
  end if;

  next_start := coalesce(p_start_at, sess.start_at);
  next_end := coalesce(p_end_at, sess.end_at);
  if next_end <= next_start then
    raise exception 'end_at must be after start_at';
  end if;

  minutes := public.reported_surf_minutes(next_start, next_end);

  perform set_config('beachhero.reviewing_surf_session', '1', true);

  if decision = 'eligible' then
    if (extract(epoch from (next_end - next_start)) / 3600.0) > 18
       and coalesce(p_review_notes, '') = '' then
      raise exception 'unusually long sessions require review notes before eligibility';
    end if;

    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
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
    -- Moderator-applied time correction. Does not award SurfHero hours until eligible.
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
      status = 'corrected',
      eligible_minutes = 0,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_notes = coalesce(p_review_notes, 'Moderator corrected session times.')
    where id = sess.id
    returning * into sess;

  else
    -- needs_review: re-queue; clear any prior eligibility award.
    update public.surf_sessions
    set
      start_at = next_start,
      end_at = next_end,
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
  'Moderator eligibility decisions. Only eligible sets eligible_minutes from server-computed duration. No artificial hour cap.';
