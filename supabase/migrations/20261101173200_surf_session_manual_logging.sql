-- HERO-13: manual self-reported surf session logging hardening.
-- Beach-local date alignment, owner audit trail, and discovery→hours linking.

-- Optional link from a private media-discovery request to a SurfHero hours session.
alter table public.footage_search_requests
  add column if not exists surf_session_id uuid
    references public.surf_sessions (id) on delete set null;

create index if not exists footage_search_surf_session_idx
  on public.footage_search_requests (surf_session_id)
  where surf_session_id is not null;

comment on column public.footage_search_requests.surf_session_id is
  'Optional linked surf_hours session; discovery alone never awards SurfHero eligibility.';

-- ---------------------------------------------------------------------------
-- Align local_surf_date to the beach IANA timezone (not UTC±1).
-- ---------------------------------------------------------------------------

alter table public.surf_sessions
  drop constraint if exists surf_sessions_date_alignment;

create or replace function public.surf_sessions_beach_local_date_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  beach_tz text;
  start_local_date date;
begin
  select timezone into beach_tz
  from public.beaches
  where id = new.beach_id;

  if beach_tz is null then
    raise exception 'surf session beach is required for local date validation';
  end if;

  start_local_date := (new.start_at at time zone beach_tz)::date;
  if new.local_surf_date is distinct from start_local_date then
    raise exception
      'local_surf_date must match the beach-local start date (%)',
      start_local_date;
  end if;

  return new;
end;
$$;

drop trigger if exists surf_sessions_beach_local_date_guard on public.surf_sessions;
create trigger surf_sessions_beach_local_date_guard
  before insert or update of beach_id, start_at, end_at, local_surf_date
  on public.surf_sessions
  for each row execute function public.surf_sessions_beach_local_date_guard();

comment on function public.surf_sessions_beach_local_date_guard() is
  'Ensures surf_sessions.local_surf_date matches start_at in the beach IANA timezone.';

-- ---------------------------------------------------------------------------
-- Privacy-respecting audit trail for create/correct/submit transitions.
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
    'duration_anomaly', new.duration_anomaly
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
    'duration_anomaly', old.duration_anomaly
  );

  if new.status is distinct from old.status then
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

drop trigger if exists surf_sessions_write_audit on public.surf_sessions;
create trigger surf_sessions_write_audit
  after insert or update on public.surf_sessions
  for each row execute function public.surf_sessions_write_audit();

comment on function public.surf_sessions_write_audit() is
  'Writes session_audit_events for create, submit, and correction changes.';

-- ---------------------------------------------------------------------------
-- Optional link from a private media-discovery request into SurfHero hours.
-- Does not auto-award eligibility; creates/reuses a draft/submitted session.
-- ---------------------------------------------------------------------------

create or replace function public.link_discovery_to_surf_session(
  p_footage_search_id uuid,
  p_submit boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  req public.footage_search_requests%rowtype;
  session_id uuid;
  target_status public.surf_session_status;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  select * into req
  from public.footage_search_requests
  where id = p_footage_search_id
    and surfer_id = auth.uid();

  if not found then
    raise exception 'footage search request not found';
  end if;

  if req.surf_session_id is not null then
    return req.surf_session_id;
  end if;

  target_status := case when p_submit then 'submitted'::public.surf_session_status
                        else 'draft'::public.surf_session_status end;

  insert into public.surf_sessions (
    surfer_id,
    beach_id,
    source,
    purpose,
    local_surf_date,
    start_at,
    end_at,
    status,
    surfer_notes
  ) values (
    auth.uid(),
    req.beach_id,
    'self_reported',
    'surf_hours',
    req.local_surf_date,
    req.approx_start_at,
    req.approx_end_at,
    target_status,
    'Created from private footage-discovery request (still self-reported; not GPS-verified).'
  )
  returning id into session_id;

  update public.footage_search_requests
  set surf_session_id = session_id
  where id = req.id
    and surfer_id = auth.uid()
    and surf_session_id is null;

  return session_id;
end;
$$;

revoke all on function public.link_discovery_to_surf_session(uuid, boolean) from public;
grant execute on function public.link_discovery_to_surf_session(uuid, boolean) to authenticated;

comment on function public.link_discovery_to_surf_session(uuid, boolean) is
  'Deduplicate: create or reuse a self-reported surf_hours session from a private media_discovery request.';
