-- HERO-16: privacy-safe historical footage matching (web MVP, local-only).
--
-- Matching policy:
-- * Only footage_search_requests with purpose=media_discovery, source=self_reported,
--   consent_at set, status in (submitted, searching), and profiles.matching_opt_in=true.
-- * Never scan SurfHero hours sessions for this iteration.
-- * Overlap is half-open UTC ranges [start, end): adjacent windows do not match.
-- * Eligible media must be linked to a ready Surf Drop on the same beach, ready,
--   and not rejected/removed. Match inserts are always pending_auth.
-- * Service-role only. Clients never receive discovery times or Storage paths.
-- * Unique (surfer_id, media_asset_id) + ON CONFLICT DO NOTHING keeps reruns idempotent
--   and does not revive withdrawn candidates.
-- * Cancellation, matching opt-out, media removal, and drop invalidation withdraw
--   related candidates (including previously authorized previews).

-- ---------------------------------------------------------------------------
-- Indexes for bounded beach/time lookups
-- ---------------------------------------------------------------------------

create index if not exists surf_drops_beach_capture_window_idx
  on public.surf_drops (beach_id, capture_start_at, capture_end_at)
  where status = 'ready';

create index if not exists footage_search_matchable_idx
  on public.footage_search_requests (beach_id, status, consent_at)
  where purpose = 'media_discovery'
    and source = 'self_reported';

create index if not exists media_assets_drop_matchable_idx
  on public.media_assets (surf_drop_id, beach_id, status, moderation_status)
  where surf_drop_id is not null
    and status = 'ready';

-- ---------------------------------------------------------------------------
-- Withdraw helpers (trusted / trigger use)
-- ---------------------------------------------------------------------------

create or replace function public.withdraw_footage_candidates_for_search(
  p_search_request_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  withdrawn_count integer := 0;
begin
  if p_search_request_id is null then
    return 0;
  end if;

  update public.footage_candidates
  set authorization_status = 'withdrawn',
      updated_at = now()
  where search_request_id = p_search_request_id
    and authorization_status is distinct from 'withdrawn';

  get diagnostics withdrawn_count = row_count;
  return withdrawn_count;
end;
$$;

create or replace function public.withdraw_footage_candidates_for_surfer(
  p_surfer_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  withdrawn_count integer := 0;
begin
  if p_surfer_id is null then
    return 0;
  end if;

  update public.footage_candidates
  set authorization_status = 'withdrawn',
      updated_at = now()
  where surfer_id = p_surfer_id
    and authorization_status is distinct from 'withdrawn';

  get diagnostics withdrawn_count = row_count;
  return withdrawn_count;
end;
$$;

create or replace function public.withdraw_footage_candidates_for_media(
  p_media_asset_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  withdrawn_count integer := 0;
begin
  if p_media_asset_id is null then
    return 0;
  end if;

  update public.footage_candidates
  set authorization_status = 'withdrawn',
      updated_at = now()
  where media_asset_id = p_media_asset_id
    and authorization_status is distinct from 'withdrawn';

  get diagnostics withdrawn_count = row_count;
  return withdrawn_count;
end;
$$;

create or replace function public.withdraw_footage_candidates_for_drop(
  p_surf_drop_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  withdrawn_count integer := 0;
begin
  if p_surf_drop_id is null then
    return 0;
  end if;

  update public.footage_candidates c
  set authorization_status = 'withdrawn',
      updated_at = now()
  from public.media_assets m
  where m.id = c.media_asset_id
    and m.surf_drop_id = p_surf_drop_id
    and c.authorization_status is distinct from 'withdrawn';

  get diagnostics withdrawn_count = row_count;
  return withdrawn_count;
end;
$$;

revoke all on function public.withdraw_footage_candidates_for_search(uuid)
  from public, anon, authenticated;
revoke all on function public.withdraw_footage_candidates_for_surfer(uuid)
  from public, anon, authenticated;
revoke all on function public.withdraw_footage_candidates_for_media(uuid)
  from public, anon, authenticated;
revoke all on function public.withdraw_footage_candidates_for_drop(uuid)
  from public, anon, authenticated;

grant execute on function public.withdraw_footage_candidates_for_search(uuid) to service_role;
grant execute on function public.withdraw_footage_candidates_for_surfer(uuid) to service_role;
grant execute on function public.withdraw_footage_candidates_for_media(uuid) to service_role;
grant execute on function public.withdraw_footage_candidates_for_drop(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Reconciliation triggers
-- ---------------------------------------------------------------------------

create or replace function public.footage_search_matching_reconcile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and new.status = 'cancelled'
     and old.status is distinct from 'cancelled' then
    perform public.withdraw_footage_candidates_for_search(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists footage_search_matching_reconcile on public.footage_search_requests;
create trigger footage_search_matching_reconcile
  after update of status on public.footage_search_requests
  for each row
  execute function public.footage_search_matching_reconcile();

create or replace function public.profiles_matching_opt_out_reconcile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and new.matching_opt_in is distinct from true
     and old.matching_opt_in is true then
    perform public.withdraw_footage_candidates_for_surfer(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_matching_opt_out_reconcile on public.profiles;
create trigger profiles_matching_opt_out_reconcile
  after update of matching_opt_in on public.profiles
  for each row
  execute function public.profiles_matching_opt_out_reconcile();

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
       or new.surf_drop_id is null then
      if old.moderation_status is distinct from new.moderation_status
         or old.status is distinct from new.status
         or old.surf_drop_id is distinct from new.surf_drop_id then
        perform public.withdraw_footage_candidates_for_media(new.id);
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists media_assets_matching_reconcile on public.media_assets;
create trigger media_assets_matching_reconcile
  after update of moderation_status, status, surf_drop_id on public.media_assets
  for each row
  execute function public.media_assets_matching_reconcile();

create or replace function public.surf_drops_matching_reconcile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE'
     and new.status = 'removed'
     and old.status is distinct from 'removed' then
    perform public.withdraw_footage_candidates_for_drop(new.id);
  elsif tg_op = 'DELETE' then
    perform public.withdraw_footage_candidates_for_drop(old.id);
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists surf_drops_matching_reconcile on public.surf_drops;
create trigger surf_drops_matching_reconcile
  after update of status or delete on public.surf_drops
  for each row
  execute function public.surf_drops_matching_reconcile();

-- ---------------------------------------------------------------------------
-- Core matcher (service_role only)
-- ---------------------------------------------------------------------------

create or replace function public.match_footage_search_request(
  p_search_request_id uuid,
  p_limit integer default 25
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  req public.footage_search_requests%rowtype;
  opt_in boolean := false;
  lim integer := greatest(1, least(coalesce(p_limit, 25), 50));
  inserted_count integer := 0;
  existing_count integer := 0;
  considered_count integer := 0;
begin
  if p_search_request_id is null then
    raise exception 'search request id is required';
  end if;

  -- Trusted matching jobs only (service_role JWT or migration/postgres context).
  if not public.is_service_or_postgres() then
    raise exception 'footage matching requires a trusted service role';
  end if;

  select * into req
  from public.footage_search_requests
  where id = p_search_request_id
  for update;

  if not found then
    raise exception 'footage search request not found';
  end if;

  if req.purpose is distinct from 'media_discovery'
     or req.source is distinct from 'self_reported'
     or req.consent_at is null
     or req.status not in ('submitted', 'searching') then
    return jsonb_build_object(
      'ok', false,
      'reason', 'request_not_matchable',
      'search_request_id', p_search_request_id,
      'inserted', 0,
      'already_present', 0,
      'considered', 0
    );
  end if;

  select matching_opt_in into opt_in
  from public.profiles
  where id = req.surfer_id;

  if coalesce(opt_in, false) is not true then
    return jsonb_build_object(
      'ok', false,
      'reason', 'matching_opt_out',
      'search_request_id', p_search_request_id,
      'inserted', 0,
      'already_present', 0,
      'considered', 0
    );
  end if;

  if req.status = 'submitted' then
    update public.footage_search_requests
    set status = 'searching',
        updated_at = now()
    where id = req.id;
  end if;

  select count(*)::integer into considered_count
  from (
    select m.id
    from public.surf_drops d
    join public.media_assets m
      on m.surf_drop_id = d.id
     and m.photographer_id = d.photographer_id
     and m.beach_id = d.beach_id
    where d.beach_id = req.beach_id
      and d.status = 'ready'
      -- Half-open overlap: [drop_start, drop_end) ∩ [req_start, req_end)
      and d.capture_start_at < req.approx_end_at
      and req.approx_start_at < d.capture_end_at
      and m.status = 'ready'
      and m.moderation_status is distinct from 'rejected'
      and m.moderation_status is distinct from 'removed'
    order by m.created_at asc, m.id asc
    limit lim
  ) eligible;

  select count(*)::integer into existing_count
  from public.footage_candidates c
  where c.surfer_id = req.surfer_id
    and c.media_asset_id in (
      select m.id
      from public.surf_drops d
      join public.media_assets m
        on m.surf_drop_id = d.id
       and m.photographer_id = d.photographer_id
       and m.beach_id = d.beach_id
      where d.beach_id = req.beach_id
        and d.status = 'ready'
        and d.capture_start_at < req.approx_end_at
        and req.approx_start_at < d.capture_end_at
        and m.status = 'ready'
        and m.moderation_status is distinct from 'rejected'
        and m.moderation_status is distinct from 'removed'
      order by m.created_at asc, m.id asc
      limit lim
    );

  insert into public.footage_candidates (
    surfer_id,
    media_asset_id,
    search_request_id,
    authorization_status,
    match_basis
  )
  select
    req.surfer_id,
    m.id,
    req.id,
    'pending_auth',
    'beach_time_overlap'
  from public.surf_drops d
  join public.media_assets m
    on m.surf_drop_id = d.id
   and m.photographer_id = d.photographer_id
   and m.beach_id = d.beach_id
  where d.beach_id = req.beach_id
    and d.status = 'ready'
    and d.capture_start_at < req.approx_end_at
    and req.approx_start_at < d.capture_end_at
    and m.status = 'ready'
    and m.moderation_status is distinct from 'rejected'
    and m.moderation_status is distinct from 'removed'
  order by m.created_at asc, m.id asc
  limit lim
  on conflict (surfer_id, media_asset_id) do nothing;

  get diagnostics inserted_count = row_count;

  return jsonb_build_object(
    'ok', true,
    'reason', 'matched',
    'search_request_id', p_search_request_id,
    'inserted', inserted_count,
    'already_present', existing_count,
    'considered', considered_count,
    'limit', lim
  );
end;
$$;

revoke all on function public.match_footage_search_request(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.match_footage_search_request(uuid, integer) to service_role;

comment on function public.match_footage_search_request(uuid, integer) is
  'HERO-16 trusted matcher: consented media_discovery requests → pending_auth candidates from beach/time Surf Drop overlap. Service-role only; never auto-authorizes or scores.';

comment on function public.withdraw_footage_candidates_for_search(uuid) is
  'Withdraws candidates for a cancelled discovery request.';

comment on function public.withdraw_footage_candidates_for_surfer(uuid) is
  'Withdraws all candidates when a surfer opts out of matching.';

comment on function public.withdraw_footage_candidates_for_media(uuid) is
  'Withdraws candidates when media is removed/rejected or unlinked from its drop.';

comment on function public.withdraw_footage_candidates_for_drop(uuid) is
  'Withdraws candidates when a Surf Drop is removed or deleted.';
