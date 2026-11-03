-- HERO-16 follow-up: terminal withdrawals, privacy-safe photographer share UX,
-- and provenance reconciliation for beach/time/drop edits.
--
-- 1) withdrawn is terminal for ordinary photographers; pending→visible requires
--    live matching_opt_in + non-cancelled consented discovery (when linked).
-- 2) Photographers no longer SELECT raw footage_candidates (no surfer_id /
--    search_request_id roster). They use footage_share_queue + authorize RPC.
-- 3) Material edits to discovery windows, drop capture windows/beach, or media
--    drop linkage withdraw related candidates (including authorized previews).

-- ---------------------------------------------------------------------------
-- Consent / share eligibility helper
-- ---------------------------------------------------------------------------

create or replace function public.footage_candidate_share_allowed(
  p_surfer_id uuid,
  p_search_request_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  opt_in boolean := false;
  req public.footage_search_requests%rowtype;
begin
  if p_surfer_id is null then
    return false;
  end if;

  select matching_opt_in into opt_in
  from public.profiles
  where id = p_surfer_id;

  if coalesce(opt_in, false) is not true then
    return false;
  end if;

  if p_search_request_id is null then
    -- Discovery-linked matching is the HERO-16 path; session-only rows cannot
    -- be newly authorized without an explicit consented discovery context.
    return false;
  end if;

  select * into req
  from public.footage_search_requests
  where id = p_search_request_id;

  if not found then
    return false;
  end if;

  if req.surfer_id is distinct from p_surfer_id then
    return false;
  end if;

  if req.consent_at is null then
    return false;
  end if;

  if req.status = 'cancelled' then
    return false;
  end if;

  if req.purpose is distinct from 'media_discovery'
     or req.source is distinct from 'self_reported' then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.footage_candidate_share_allowed(uuid, uuid)
  from public, anon;
-- Authenticated may execute: inbox preview_available and authorize RPC depend on it.
-- It only returns a boolean and requires knowing surfer_id + search_request_id.
grant execute on function public.footage_candidate_share_allowed(uuid, uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Candidate guard: terminal withdrawn + consent-gated authorization
-- ---------------------------------------------------------------------------

create or replace function public.footage_candidates_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  media_photographer uuid;
  search_owner uuid;
  authorizing boolean :=
    coalesce(nullif(current_setting('beachhero.authorizing_candidate', true), ''), '') = '1';
begin
  select photographer_id into media_photographer
  from public.media_assets where id = new.media_asset_id;

  if media_photographer is null then
    raise exception 'footage candidate media_asset_id is invalid';
  end if;

  if new.search_request_id is not null then
    select surfer_id into search_owner
    from public.footage_search_requests where id = new.search_request_id;
    if search_owner is null or search_owner is distinct from new.surfer_id then
      raise exception 'footage candidate search_request must belong to the same surfer';
    end if;
  end if;

  if tg_op = 'INSERT' then
    if not public.is_trusted_reviewer() then
      raise exception 'only trusted matching jobs or moderators may create footage candidates';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.surfer_id is distinct from old.surfer_id
     or new.media_asset_id is distinct from old.media_asset_id
     or new.search_request_id is distinct from old.search_request_id
     or new.surf_session_id is distinct from old.surf_session_id then
    if not public.is_trusted_reviewer() then
      raise exception 'cannot rebind footage candidate ownership or media';
    end if;
  end if;

  if new.authorization_status is distinct from old.authorization_status then
    -- withdrawn is terminal for routine photographer / client flows.
    if old.authorization_status = 'withdrawn'
       and not public.is_trusted_reviewer() then
      raise exception 'withdrawn candidates cannot be reauthorized';
    end if;

    if not (
      public.is_trusted_reviewer()
      or authorizing
      or media_photographer = auth.uid()
    ) then
      raise exception 'only the media photographer or a trusted reviewer may change candidate authorization';
    end if;

    -- Photographer (or authorize RPC) pending → visible requires live consent.
    if new.authorization_status = 'visible_to_surfer'
       and old.authorization_status = 'pending_auth'
       and not public.is_trusted_reviewer() then
      if not public.footage_candidate_share_allowed(
        new.surfer_id,
        new.search_request_id
      ) then
        raise exception 'cannot authorize candidate without live matching consent';
      end if;
      if new.authorized_at is null then
        new.authorized_at := now();
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists footage_candidates_guard on public.footage_candidates;
create trigger footage_candidates_guard
  before insert or update on public.footage_candidates
  for each row execute function public.footage_candidates_guard();

comment on function public.footage_candidates_guard() is
  'Trusted insert; blocks photographer reauth of withdrawn candidates; consent-gates pending→visible.';

-- ---------------------------------------------------------------------------
-- SELECT: surfers see own rows; photographers do not see raw candidate roster
-- ---------------------------------------------------------------------------

drop policy if exists footage_candidates_surfer_select on public.footage_candidates;
create policy footage_candidates_surfer_select
  on public.footage_candidates for select
  using (
    surfer_id = auth.uid()
    or public.is_moderator()
  );

-- Photographers authorize/withdraw via RPCs (security definer), not row UPDATE.
drop policy if exists footage_candidates_update_auth on public.footage_candidates;
create policy footage_candidates_update_auth
  on public.footage_candidates for update
  using (public.is_moderator() or public.is_service_or_postgres())
  with check (public.is_moderator() or public.is_service_or_postgres());

-- ---------------------------------------------------------------------------
-- Privacy-safe photographer share queue (no surfer_id / search IDs / match meta)
-- ---------------------------------------------------------------------------

drop view if exists public.footage_share_queue;
create view public.footage_share_queue
with (security_invoker = false)
as
select
  c.id as candidate_id,
  c.media_asset_id,
  c.authorization_status,
  m.media_type,
  m.capture_local_date,
  b.slug as beach_slug,
  b.name as beach_name
from public.footage_candidates c
join public.media_assets m on m.id = c.media_asset_id
join public.beaches b on b.id = m.beach_id
where m.photographer_id = auth.uid()
  and c.authorization_status in ('pending_auth', 'visible_to_surfer');

revoke all on public.footage_share_queue from public, anon;
grant select on public.footage_share_queue to authenticated;

comment on view public.footage_share_queue is
  'Photographer share queue: opaque candidate ids for owned media only. No surfer_id, search_request_id, or match timestamps.';

-- ---------------------------------------------------------------------------
-- Authorize / revoke share RPCs (authenticated photographers)
-- ---------------------------------------------------------------------------

create or replace function public.authorize_footage_candidate(
  p_candidate_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  candidate public.footage_candidates%rowtype;
  media_photographer uuid;
begin
  if actor is null then
    raise exception 'authentication required';
  end if;
  if p_candidate_id is null then
    raise exception 'candidate id is required';
  end if;

  select * into candidate
  from public.footage_candidates
  where id = p_candidate_id
  for update;

  if not found then
    raise exception 'candidate not found';
  end if;

  select photographer_id into media_photographer
  from public.media_assets
  where id = candidate.media_asset_id;

  if media_photographer is distinct from actor and not public.is_moderator() then
    raise exception 'only the media photographer may authorize this candidate';
  end if;

  if candidate.authorization_status = 'withdrawn' then
    raise exception 'withdrawn candidates cannot be reauthorized';
  end if;

  if candidate.authorization_status = 'visible_to_surfer' then
    return jsonb_build_object(
      'ok', true,
      'reason', 'already_authorized',
      'candidate_id', candidate.id
    );
  end if;

  if candidate.authorization_status is distinct from 'pending_auth' then
    raise exception 'candidate is not pending authorization';
  end if;

  if not public.footage_candidate_share_allowed(
    candidate.surfer_id,
    candidate.search_request_id
  ) then
    raise exception 'cannot authorize candidate without live matching consent';
  end if;

  perform set_config('beachhero.authorizing_candidate', '1', true);

  update public.footage_candidates
  set authorization_status = 'visible_to_surfer',
      authorized_at = now(),
      updated_at = now()
  where id = candidate.id;

  return jsonb_build_object(
    'ok', true,
    'reason', 'authorized',
    'candidate_id', candidate.id
  );
end;
$$;

create or replace function public.revoke_footage_candidate_share(
  p_candidate_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid := auth.uid();
  candidate public.footage_candidates%rowtype;
  media_photographer uuid;
begin
  if actor is null then
    raise exception 'authentication required';
  end if;

  select * into candidate
  from public.footage_candidates
  where id = p_candidate_id
  for update;

  if not found then
    raise exception 'candidate not found';
  end if;

  select photographer_id into media_photographer
  from public.media_assets
  where id = candidate.media_asset_id;

  if media_photographer is distinct from actor and not public.is_moderator() then
    raise exception 'only the media photographer may revoke this candidate share';
  end if;

  if candidate.authorization_status = 'withdrawn' then
    return jsonb_build_object(
      'ok', true,
      'reason', 'already_withdrawn',
      'candidate_id', candidate.id
    );
  end if;

  update public.footage_candidates
  set authorization_status = 'withdrawn',
      updated_at = now()
  where id = candidate.id;

  return jsonb_build_object(
    'ok', true,
    'reason', 'withdrawn',
    'candidate_id', candidate.id
  );
end;
$$;

revoke all on function public.authorize_footage_candidate(uuid)
  from public, anon;
revoke all on function public.revoke_footage_candidate_share(uuid)
  from public, anon;
grant execute on function public.authorize_footage_candidate(uuid) to authenticated;
grant execute on function public.revoke_footage_candidate_share(uuid) to authenticated;

comment on function public.authorize_footage_candidate(uuid) is
  'Photographer-facing opaque authorize RPC. Consent-gated; never returns surfer identity.';

comment on function public.revoke_footage_candidate_share(uuid) is
  'Photographer-facing opaque revoke RPC for pending or visible shares.';

-- ---------------------------------------------------------------------------
-- Inbox fail-closed: require live consent for preview_available
-- ---------------------------------------------------------------------------

drop view if exists public.footage_inbox;
create view public.footage_inbox
with (security_invoker = false)
as
select
  c.id as candidate_id,
  c.authorization_status,
  c.created_at,
  c.updated_at,
  m.media_type,
  m.capture_local_date,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as photographer_display_name,
  b.slug as beach_slug,
  b.name as beach_name,
  (
    c.authorization_status = 'visible_to_surfer'
    and m.status = 'ready'
    and m.moderation_status is distinct from 'rejected'
    and m.moderation_status is distinct from 'removed'
    and public.footage_candidate_share_allowed(c.surfer_id, c.search_request_id)
  ) as preview_available
from public.footage_candidates c
join public.media_assets m on m.id = c.media_asset_id
join public.profiles p on p.id = m.photographer_id
join public.beaches b on b.id = m.beach_id
where c.surfer_id = auth.uid();

revoke all on public.footage_inbox from public, anon;
grant select on public.footage_inbox to authenticated;

comment on view public.footage_inbox is
  'Minimal Your Footage inbox. preview_available also requires live matching consent/opt-in.';

-- Grant share_allowed to authenticated so security_invoker=false owner view can call it... 
-- View owner is postgres; footage_candidate_share_allowed is security definer so OK with service_role-only EXECUTE.
-- security definer functions are callable by owner regardless of grants to others when owner is superuser.
-- Keep execute for authenticated unused; inbox view runs as owner.

-- ---------------------------------------------------------------------------
-- Provenance reconciliation expansions
-- ---------------------------------------------------------------------------

create or replace function public.footage_search_matching_reconcile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.status = 'cancelled' and old.status is distinct from 'cancelled')
       or new.beach_id is distinct from old.beach_id
       or new.local_surf_date is distinct from old.local_surf_date
       or new.approx_start_at is distinct from old.approx_start_at
       or new.approx_end_at is distinct from old.approx_end_at then
      perform public.withdraw_footage_candidates_for_search(new.id);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists footage_search_matching_reconcile on public.footage_search_requests;
create trigger footage_search_matching_reconcile
  after update of status, beach_id, local_surf_date, approx_start_at, approx_end_at
  on public.footage_search_requests
  for each row
  execute function public.footage_search_matching_reconcile();

create or replace function public.media_assets_matching_reconcile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if new.moderation_status in ('rejected', 'removed')
       or new.status = 'removed'
       or new.surf_drop_id is null
       or new.surf_drop_id is distinct from old.surf_drop_id
       or new.beach_id is distinct from old.beach_id then
      if old.moderation_status is distinct from new.moderation_status
         or old.status is distinct from new.status
         or old.surf_drop_id is distinct from new.surf_drop_id
         or old.beach_id is distinct from new.beach_id then
        perform public.withdraw_footage_candidates_for_media(new.id);
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists media_assets_matching_reconcile on public.media_assets;
create trigger media_assets_matching_reconcile
  after update of moderation_status, status, surf_drop_id, beach_id
  on public.media_assets
  for each row
  execute function public.media_assets_matching_reconcile();

create or replace function public.surf_drops_matching_reconcile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.status = 'removed' and old.status is distinct from 'removed')
       or new.capture_start_at is distinct from old.capture_start_at
       or new.capture_end_at is distinct from old.capture_end_at
       or new.beach_id is distinct from old.beach_id
       or new.capture_local_date is distinct from old.capture_local_date then
      perform public.withdraw_footage_candidates_for_drop(new.id);
    end if;
  elsif tg_op = 'DELETE' then
    perform public.withdraw_footage_candidates_for_drop(old.id);
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists surf_drops_matching_reconcile on public.surf_drops;
create trigger surf_drops_matching_reconcile
  after update of status, capture_start_at, capture_end_at, beach_id, capture_local_date
     or delete
  on public.surf_drops
  for each row
  execute function public.surf_drops_matching_reconcile();
