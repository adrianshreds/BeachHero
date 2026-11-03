-- HERO-24: allow security-definer withdrawal helpers to update authorization_status
-- when surfers cancel discovery / opt out. auth.uid() remains the end-user JWT,
-- so footage_candidates_guard must accept an explicit reconcile session flag
-- (same pattern as beachhero.authorizing_candidate for photographer authorize RPCs).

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

  perform set_config('beachhero.withdrawing_candidate', '1', true);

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

  perform set_config('beachhero.withdrawing_candidate', '1', true);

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

  perform set_config('beachhero.withdrawing_candidate', '1', true);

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

  perform set_config('beachhero.withdrawing_candidate', '1', true);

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
  withdrawing boolean :=
    coalesce(nullif(current_setting('beachhero.withdrawing_candidate', true), ''), '') = '1';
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
      or withdrawing
      or media_photographer = auth.uid()
    ) then
      raise exception 'only the media photographer or a trusted reviewer may change candidate authorization';
    end if;

    -- Trusted reconcile may only move rows to withdrawn, not authorize.
    if withdrawing
       and new.authorization_status is distinct from 'withdrawn'
       and not public.is_trusted_reviewer()
       and not authorizing
       and media_photographer is distinct from auth.uid() then
      raise exception 'trusted withdrawal may only set authorization_status to withdrawn';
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

comment on function public.withdraw_footage_candidates_for_search(uuid) is
  'Trusted reconcile: withdraw all candidates for a search request (cancel/provenance).';
comment on function public.withdraw_footage_candidates_for_surfer(uuid) is
  'Trusted reconcile: withdraw all candidates for a surfer (matching opt-out).';
comment on function public.withdraw_footage_candidates_for_media(uuid) is
  'Trusted reconcile: withdraw candidates for a media asset (removal/moderation).';
comment on function public.withdraw_footage_candidates_for_drop(uuid) is
  'Trusted reconcile: withdraw candidates linked to a Surf Drop.';
comment on function public.footage_candidates_guard() is
  'Trusted insert; blocks photographer reauth of withdrawn candidates; consent-gates pending→visible; allows flagged reconcile withdrawals.';
