-- HERO-13 follow-up: discovery↔SurfHero link integrity.
-- Same-surfer + beach/date consistency, no unauthorized rebinding, concurrent-safe RPCs.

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
begin
  if tg_op = 'UPDATE'
     and new.surf_session_id is not distinct from old.surf_session_id then
    return new;
  end if;

  -- Unlinked inserts / clearing only: clearing an existing link needs a trusted reviewer.
  if new.surf_session_id is null then
    if tg_op = 'UPDATE'
       and old.surf_session_id is not null
       and not public.is_trusted_reviewer() then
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

  if sess.beach_id is distinct from new.beach_id then
    raise exception 'discovery request and surf session must share the same beach';
  end if;

  if sess.local_surf_date is distinct from new.local_surf_date then
    raise exception 'discovery request and surf session must share the same local surf date';
  end if;

  if sess.purpose is distinct from 'surf_hours' then
    raise exception 'discovery may only link to a SurfHero hours session';
  end if;

  return new;
end;
$$;

drop trigger if exists footage_search_surf_session_link_guard on public.footage_search_requests;
create trigger footage_search_surf_session_link_guard
  before insert or update of surf_session_id
  on public.footage_search_requests
  for each row execute function public.footage_search_surf_session_link_guard();

comment on function public.footage_search_surf_session_link_guard() is
  'Enforces same-surfer/beach/date discovery↔session links; blocks client rebinding outside trusted RPC.';

-- Concurrent-safe create-or-reuse from a discovery request.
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
  linked_id uuid;
  target_status public.surf_session_status;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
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

  perform set_config('beachhero.linking_discovery', '1', true);

  update public.footage_search_requests
  set surf_session_id = session_id
  where id = req.id
    and surfer_id = auth.uid()
    and surf_session_id is null
  returning surf_session_id into linked_id;

  perform set_config('beachhero.linking_discovery', '', true);

  if linked_id is null then
    -- Lost the race: another transaction linked first. Drop the orphan session.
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
  end if;

  return linked_id;
end;
$$;

revoke all on function public.link_discovery_to_surf_session(uuid, boolean) from public;
grant execute on function public.link_discovery_to_surf_session(uuid, boolean) to authenticated;

comment on function public.link_discovery_to_surf_session(uuid, boolean) is
  'Locks the discovery row, creates or reuses one self-reported surf_hours session, and attaches it atomically.';

-- Attach an already-created owner session to an unlinked discovery request.
create or replace function public.attach_surf_session_to_discovery(
  p_footage_search_id uuid,
  p_session_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  req public.footage_search_requests%rowtype;
  sess public.surf_sessions%rowtype;
  linked_id uuid;
begin
  if auth.uid() is null then
    raise exception 'authentication required';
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
    if req.surf_session_id = p_session_id then
      return req.surf_session_id;
    end if;
    raise exception 'discovery request is already linked to a SurfHero session';
  end if;

  select * into sess
  from public.surf_sessions
  where id = p_session_id
    and surfer_id = auth.uid();

  if not found then
    raise exception 'surf session not found for your account';
  end if;

  if sess.beach_id is distinct from req.beach_id
     or sess.local_surf_date is distinct from req.local_surf_date then
    raise exception 'surf session beach/date must match the discovery request';
  end if;

  if sess.purpose is distinct from 'surf_hours' then
    raise exception 'discovery may only link to a SurfHero hours session';
  end if;

  perform set_config('beachhero.linking_discovery', '1', true);

  update public.footage_search_requests
  set surf_session_id = p_session_id
  where id = req.id
    and surfer_id = auth.uid()
    and surf_session_id is null
  returning surf_session_id into linked_id;

  perform set_config('beachhero.linking_discovery', '', true);

  if linked_id is null then
    select surf_session_id into linked_id
    from public.footage_search_requests
    where id = req.id
      and surfer_id = auth.uid();
    if linked_id is null then
      raise exception 'could not attach surf session to discovery request';
    end if;
    if linked_id is distinct from p_session_id then
      raise exception 'discovery request is already linked to a SurfHero session';
    end if;
  end if;

  return linked_id;
end;
$$;

revoke all on function public.attach_surf_session_to_discovery(uuid, uuid) from public;
grant execute on function public.attach_surf_session_to_discovery(uuid, uuid) to authenticated;

comment on function public.attach_surf_session_to_discovery(uuid, uuid) is
  'Atomically attaches an owned surf_hours session to an unlinked discovery request after beach/date checks.';
