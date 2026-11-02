-- HERO-13: keep discovery↔SurfHero links consistent for their lifetime.
-- Reject unilateral beach/date drift, allow atomic corrections, clear links on draft delete,
-- and provide a transactional discovery-prefilled create/attach/submit RPC.

-- ---------------------------------------------------------------------------
-- Lifetime consistency on discovery rows (including beach/date edits).
-- ---------------------------------------------------------------------------

create or replace function public.footage_search_surf_session_link_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  sess public.surf_sessions%rowtype;
  linking boolean := coalesce(
    nullif(current_setting('beachhero.linking_discovery', true), ''),
    ''
  ) = '1';
  clearing boolean := coalesce(
    nullif(current_setting('beachhero.clearing_discovery_link', true), ''),
    ''
  ) = '1';
  correcting boolean := coalesce(
    nullif(current_setting('beachhero.correcting_linked_pair', true), ''),
    ''
  ) = '1';
begin
  -- Link id unchanged: still enforce beach/date/owner consistency while linked.
  if tg_op = 'UPDATE'
     and new.surf_session_id is not distinct from old.surf_session_id then
    if new.surf_session_id is not null and not correcting then
      select * into sess
      from public.surf_sessions
      where id = new.surf_session_id;

      if not found then
        raise exception 'linked surf session does not exist';
      end if;
      if sess.surfer_id is distinct from new.surfer_id then
        raise exception 'discovery request and surf session must belong to the same surfer';
      end if;
      if sess.beach_id is distinct from new.beach_id
         or sess.local_surf_date is distinct from new.local_surf_date then
        raise exception
          'cannot change discovery beach/date while linked to a SurfHero session; use the linked correction path';
      end if;
    end if;
    return new;
  end if;

  -- Clearing the link.
  if new.surf_session_id is null then
    if tg_op = 'UPDATE'
       and old.surf_session_id is not null
       and not public.is_trusted_reviewer()
       and not clearing then
      raise exception
        'cannot rebind or clear an existing discovery↔SurfHero session link';
    end if;
    return new;
  end if;

  -- Setting or changing a link requires the validated RPC (or a trusted reviewer).
  if not public.is_trusted_reviewer() and not linking then
    raise exception
      'discovery↔SurfHero links must use the validated link RPC';
  end if;

  if tg_op = 'UPDATE'
     and old.surf_session_id is not null
     and new.surf_session_id is distinct from old.surf_session_id
     and not public.is_trusted_reviewer() then
    raise exception
      'cannot rebind or clear an existing discovery↔SurfHero session link';
  end if;

  select * into sess
  from public.surf_sessions
  where id = new.surf_session_id;

  if not found then
    raise exception 'linked surf session does not exist';
  end if;

  if sess.surfer_id is distinct from new.surfer_id then
    raise exception 'discovery request and surf session must belong to the same surfer';
  end if;

  if not correcting then
    if sess.beach_id is distinct from new.beach_id then
      raise exception 'discovery request and surf session must share the same beach';
    end if;
    if sess.local_surf_date is distinct from new.local_surf_date then
      raise exception 'discovery request and surf session must share the same local surf date';
    end if;
  end if;

  if sess.purpose is distinct from 'surf_hours' then
    raise exception 'discovery may only link to a SurfHero hours session';
  end if;

  return new;
end;
$$;

drop trigger if exists footage_search_surf_session_link_guard on public.footage_search_requests;
create trigger footage_search_surf_session_link_guard
  before insert or update of surf_session_id, beach_id, local_surf_date
  on public.footage_search_requests
  for each row execute function public.footage_search_surf_session_link_guard();

-- ---------------------------------------------------------------------------
-- Reciprocal guard: linked SurfHero sessions cannot drift beach/date alone.
-- ---------------------------------------------------------------------------

create or replace function public.surf_sessions_discovery_link_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  correcting boolean := coalesce(
    nullif(current_setting('beachhero.correcting_linked_pair', true), ''),
    ''
  ) = '1';
  linked_count integer;
begin
  if tg_op = 'UPDATE'
     and new.beach_id is not distinct from old.beach_id
     and new.local_surf_date is not distinct from old.local_surf_date then
    return new;
  end if;

  if correcting or public.is_trusted_reviewer() then
    return new;
  end if;

  select count(*) into linked_count
  from public.footage_search_requests
  where surf_session_id = new.id
    and (
      beach_id is distinct from new.beach_id
      or local_surf_date is distinct from new.local_surf_date
      or surfer_id is distinct from new.surfer_id
    );

  if linked_count > 0 then
    raise exception
      'cannot change surf session beach/date while linked to a discovery request; use the linked correction path';
  end if;

  return new;
end;
$$;

drop trigger if exists surf_sessions_discovery_link_guard on public.surf_sessions;
create trigger surf_sessions_discovery_link_guard
  before update of beach_id, local_surf_date
  on public.surf_sessions
  for each row execute function public.surf_sessions_discovery_link_guard();

comment on function public.surf_sessions_discovery_link_guard() is
  'Rejects unilateral beach/date edits on SurfHero sessions that remain linked to discovery requests.';

-- ---------------------------------------------------------------------------
-- Clear discovery links before deleting a session so ON DELETE SET NULL succeeds.
-- ---------------------------------------------------------------------------

create or replace function public.surf_sessions_clear_discovery_links_on_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('beachhero.clearing_discovery_link', '1', true);
  update public.footage_search_requests
  set surf_session_id = null
  where surf_session_id = old.id;
  perform set_config('beachhero.clearing_discovery_link', '', true);
  return old;
end;
$$;

drop trigger if exists surf_sessions_clear_discovery_links_on_delete on public.surf_sessions;
create trigger surf_sessions_clear_discovery_links_on_delete
  before delete on public.surf_sessions
  for each row execute function public.surf_sessions_clear_discovery_links_on_delete();

comment on function public.surf_sessions_clear_discovery_links_on_delete() is
  'Clears discovery↔session links before session delete so FK ON DELETE SET NULL cannot fight the rebind guard.';

-- ---------------------------------------------------------------------------
-- Atomic beach/date (+ optional times) correction for a linked pair.
-- ---------------------------------------------------------------------------

create or replace function public.correct_linked_discovery_session(
  p_session_id uuid,
  p_beach_id uuid,
  p_local_surf_date date,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_notes text default null,
  p_submit boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  sess public.surf_sessions%rowtype;
  target_status public.surf_session_status;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  select * into sess
  from public.surf_sessions
  where id = p_session_id
    and surfer_id = auth.uid()
  for update;

  if not found then
    raise exception 'surf session not found for your account';
  end if;

  if sess.status not in ('draft', 'submitted', 'needs_review') then
    raise exception 'reviewed surf sessions cannot be corrected by clients';
  end if;

  if not exists (
    select 1 from public.footage_search_requests
    where surf_session_id = sess.id
      and surfer_id = auth.uid()
  ) then
    raise exception 'surf session is not linked to a discovery request';
  end if;

  if p_end_at <= p_start_at then
    raise exception 'end time must be after start time';
  end if;

  target_status := case
    when p_submit then 'submitted'::public.surf_session_status
    else sess.status
  end;

  perform set_config('beachhero.correcting_linked_pair', '1', true);

  update public.surf_sessions
  set
    beach_id = p_beach_id,
    local_surf_date = p_local_surf_date,
    start_at = p_start_at,
    end_at = p_end_at,
    surfer_notes = p_notes,
    status = target_status
  where id = sess.id
    and surfer_id = auth.uid();

  update public.footage_search_requests
  set
    beach_id = p_beach_id,
    local_surf_date = p_local_surf_date,
    approx_start_at = p_start_at,
    approx_end_at = p_end_at
  where surf_session_id = sess.id
    and surfer_id = auth.uid();

  perform set_config('beachhero.correcting_linked_pair', '', true);

  return sess.id;
end;
$$;

revoke all on function public.correct_linked_discovery_session(uuid, uuid, date, timestamptz, timestamptz, text, boolean) from public;
grant execute on function public.correct_linked_discovery_session(uuid, uuid, date, timestamptz, timestamptz, text, boolean) to authenticated;

comment on function public.correct_linked_discovery_session(uuid, uuid, date, timestamptz, timestamptz, text, boolean) is
  'Atomically corrects beach/date/times on a linked SurfHero session and its discovery request without breaking the link.';

-- ---------------------------------------------------------------------------
-- Transactional discovery-prefilled create → attach → optional submit.
-- ---------------------------------------------------------------------------

create or replace function public.create_surf_session_from_discovery(
  p_footage_search_id uuid,
  p_beach_id uuid,
  p_local_surf_date date,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_notes text default null,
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
  linked_id uuid;
  target_status public.surf_session_status;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
  end if;

  if p_end_at <= p_start_at then
    raise exception 'end time must be after start time';
  end if;

  select * into req
  from public.footage_search_requests
  where id = p_footage_search_id
    and surfer_id = auth.uid()
  for update;

  if not found then
    raise exception 'footage search request not found';
  end if;

  if req.surf_session_id is not null then
    return req.surf_session_id;
  end if;

  if req.beach_id is distinct from p_beach_id
     or req.local_surf_date is distinct from p_local_surf_date then
    raise exception 'surf session beach/date must match the discovery request';
  end if;

  target_status := case
    when p_submit then 'submitted'::public.surf_session_status
    else 'draft'::public.surf_session_status
  end;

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
    p_beach_id,
    'self_reported',
    'surf_hours',
    p_local_surf_date,
    p_start_at,
    p_end_at,
    target_status,
    p_notes
  )
  returning id into session_id;

  perform set_config('beachhero.linking_discovery', '1', true);

  update public.footage_search_requests
  set surf_session_id = session_id
  where id = req.id
    and surfer_id = auth.uid()
    and surf_session_id is null
  returning surf_session_id into linked_id;

  perform set_config('beachhero.linking_discovery', '', true);

  if linked_id is null then
    -- Race: another txn linked first. Remove our unlinked session (still draft or just created).
    delete from public.surf_sessions
    where id = session_id
      and surfer_id = auth.uid();

    select surf_session_id into linked_id
    from public.footage_search_requests
    where id = req.id
      and surfer_id = auth.uid();

    if linked_id is null then
      raise exception 'could not link discovery request to a surf session';
    end if;
    return linked_id;
  end if;

  return session_id;
end;
$$;

revoke all on function public.create_surf_session_from_discovery(uuid, uuid, date, timestamptz, timestamptz, text, boolean) from public;
grant execute on function public.create_surf_session_from_discovery(uuid, uuid, date, timestamptz, timestamptz, text, boolean) to authenticated;

comment on function public.create_surf_session_from_discovery(uuid, uuid, date, timestamptz, timestamptz, text, boolean) is
  'Single-transaction discovery-prefilled SurfHero session create/attach/optional submit with race-safe reuse.';
