-- HERO-5 security review fixes (PR #4): close privilege-escalation gaps,
-- protect scoring/referral data, gate public media on moderation, remove
-- arbitrary 18h session hard-cap in favor of integrity + anomaly review.

-- ---------------------------------------------------------------------------
-- Trusted context helpers
-- ---------------------------------------------------------------------------

create or replace function public.is_service_or_postgres()
returns boolean
language sql
stable
as $$
  -- Must not use current_user: security-definer triggers run as the owner
  -- (postgres), which would incorrectly treat every client write as trusted.
  -- Trust service_role JWTs, or migration/test sessions with no end-user JWT.
  select
    coalesce(auth.role(), '') = 'service_role'
    or (
      nullif(current_setting('request.jwt.claim.sub', true), '') is null
      and session_user in ('postgres', 'supabase_admin')
    );
$$;

create or replace function public.is_trusted_reviewer()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_moderator() or public.is_service_or_postgres();
$$;

-- ---------------------------------------------------------------------------
-- 6/7: Session duration — drop hard 18h cap; keep integrity + anomaly flag
-- ---------------------------------------------------------------------------

alter table public.surf_sessions
  drop constraint if exists surf_sessions_duration_cap;

alter table public.surf_sessions
  add column if not exists duration_anomaly boolean
    generated always as (
      (extract(epoch from (end_at - start_at)) / 3600.0) > 18
    ) stored;

alter table public.surf_sessions
  drop constraint if exists surf_sessions_date_alignment;

alter table public.surf_sessions
  add constraint surf_sessions_date_alignment check (
    local_surf_date >= ((start_at at time zone 'UTC')::date - 1)
    and local_surf_date <= ((end_at at time zone 'UTC')::date + 1)
  );

create or replace function public.surf_sessions_client_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_trusted_reviewer() then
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
    if new.status = 'submitted'
       and (extract(epoch from (new.end_at - new.start_at)) / 3600.0) > 18 then
      -- Long sessions are accepted but queued for review (no hard 18h reject).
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

  return new;
end;
$$;

drop trigger if exists surf_sessions_client_guard on public.surf_sessions;
create trigger surf_sessions_client_guard
  before insert or update on public.surf_sessions
  for each row execute function public.surf_sessions_client_guard();

drop policy if exists surf_sessions_owner_insert on public.surf_sessions;
create policy surf_sessions_owner_insert
  on public.surf_sessions for insert
  with check (
    surfer_id = auth.uid()
    and public.has_role('surfer')
    and source = 'self_reported'
    and purpose = 'surf_hours'
    and status in ('draft', 'submitted', 'needs_review')
    and reviewed_by is null
    and reviewed_at is null
    and review_notes is null
  );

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
    )
  );

create policy surf_sessions_moderator_review
  on public.surf_sessions for update
  using (public.is_moderator())
  with check (public.is_moderator());

-- ---------------------------------------------------------------------------
-- 2: Footage candidates — trusted insert only; photographer may authorize
-- ---------------------------------------------------------------------------

drop policy if exists footage_candidates_service_insert on public.footage_candidates;
create policy footage_candidates_trusted_insert
  on public.footage_candidates for insert
  with check (public.is_moderator() or public.is_service_or_postgres());

create or replace function public.footage_candidates_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  media_photographer uuid;
  search_owner uuid;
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
    if not (
      public.is_trusted_reviewer()
      or media_photographer = auth.uid()
    ) then
      raise exception 'only the media photographer or a trusted reviewer may change candidate authorization';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists footage_candidates_guard on public.footage_candidates;
create trigger footage_candidates_guard
  before insert or update on public.footage_candidates
  for each row execute function public.footage_candidates_guard();

drop policy if exists footage_candidates_update_auth on public.footage_candidates;
create policy footage_candidates_update_auth
  on public.footage_candidates for update
  using (
    public.is_moderator()
    or public.is_photographer_of_media(media_asset_id)
  )
  with check (
    public.is_moderator()
    or public.is_photographer_of_media(media_asset_id)
  );

-- ---------------------------------------------------------------------------
-- 1/7: Identity claims — photographer/moderator approve; photographer matches media
-- ---------------------------------------------------------------------------

create or replace function public.identity_claims_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  media_photographer uuid;
begin
  select photographer_id into media_photographer
  from public.media_assets where id = new.media_asset_id;

  if media_photographer is null then
    raise exception 'identity claim media_asset_id is invalid';
  end if;

  if new.photographer_id is distinct from media_photographer then
    raise exception 'identity claim photographer_id must match media_assets.photographer_id';
  end if;

  if tg_op = 'INSERT' then
    if not public.is_trusted_reviewer() then
      if new.surfer_id is distinct from auth.uid() then
        raise exception 'surfers may only create claims for themselves';
      end if;
      if new.status is distinct from 'requested' then
        raise exception 'surfers may only create claims in requested status';
      end if;
      if new.photographer_note is not null or new.decided_at is not null then
        raise exception 'surfers cannot set photographer decision fields';
      end if;
    end if;
    return new;
  end if;

  -- Immutable provenance fields
  if new.surfer_id is distinct from old.surfer_id
     or new.photographer_id is distinct from old.photographer_id
     or new.media_asset_id is distinct from old.media_asset_id
     or new.candidate_id is distinct from old.candidate_id then
    if not public.is_trusted_reviewer() then
      raise exception 'cannot rebind identity claim participants or media';
    end if;
  end if;

  if new.status is distinct from old.status
     or new.photographer_note is distinct from old.photographer_note
     or new.decided_at is distinct from old.decided_at then
    if not (
      public.is_trusted_reviewer()
      or old.photographer_id = auth.uid()
    ) then
      -- Surfers may dispute or leave a message, but never approve/reject.
      if auth.uid() = old.surfer_id
         and new.status in ('disputed', 'requested')
         and old.status in ('requested', 'disputed', 'rejected')
         and new.photographer_note is not distinct from old.photographer_note
         and new.decided_at is not distinct from old.decided_at then
        return new;
      end if;
      raise exception 'only the claim photographer or a trusted reviewer may decide identity claims';
    end if;
    if new.status = 'approved' and new.decided_at is null then
      new.decided_at := now();
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists identity_claims_guard on public.identity_claims;
create trigger identity_claims_guard
  before insert or update on public.identity_claims
  for each row execute function public.identity_claims_guard();

drop policy if exists identity_claims_photographer_update on public.identity_claims;
create policy identity_claims_surfer_update_safe
  on public.identity_claims for update
  using (surfer_id = auth.uid())
  with check (
    surfer_id = auth.uid()
    and status in ('requested', 'disputed')
  );

create policy identity_claims_photographer_decide
  on public.identity_claims for update
  using (
    photographer_id = auth.uid()
    and public.has_role('photographer')
  )
  with check (
    photographer_id = auth.uid()
    and status in ('approved', 'rejected', 'resolved', 'disputed', 'requested')
  );

create policy identity_claims_moderator_update
  on public.identity_claims for update
  using (public.is_moderator())
  with check (public.is_moderator());

-- Credit ledger using media photographer (defense in depth)
create or replace function public.award_beachhero_point_on_claim_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_beach_id uuid;
  v_capture_date date;
  v_media_photographer uuid;
begin
  if new.status = 'approved'
     and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    select m.beach_id, m.capture_local_date, m.photographer_id
      into v_beach_id, v_capture_date, v_media_photographer
    from public.media_assets m
    where m.id = new.media_asset_id;

    if v_media_photographer is distinct from new.photographer_id then
      raise exception 'refusing BeachHero award: claim photographer does not own media';
    end if;

    insert into public.beachhero_connection_ledger (
      surfer_id,
      photographer_id,
      beach_id,
      capture_local_date,
      claim_id,
      points,
      status
    )
    values (
      new.surfer_id,
      v_media_photographer,
      v_beach_id,
      v_capture_date,
      new.id,
      1,
      'active'
    )
    on conflict (surfer_id, photographer_id, beach_id, capture_local_date)
      where (status = 'active')
    do nothing;
  end if;

  if tg_op = 'UPDATE'
     and new.status in ('rejected', 'resolved')
     and old.status = 'approved' then
    update public.beachhero_connection_ledger
    set status = 'reversed',
        reversed_at = now(),
        reversal_reason = 'claim_status_' || new.status::text
    where claim_id = new.id
      and status = 'active';
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4: Protect raw ledger + referral token hashes
-- ---------------------------------------------------------------------------

drop policy if exists beachhero_ledger_select on public.beachhero_connection_ledger;
create policy beachhero_ledger_select
  on public.beachhero_connection_ledger for select
  using (
    photographer_id = auth.uid()
    or surfer_id = auth.uid()
    or public.is_moderator()
  );

-- Aggregate rankings remain public via definer view (no raw claim/surfer leakage).
create or replace view public.beachhero_public_rankings
with (security_invoker = false)
as
select
  l.photographer_id,
  p.display_name,
  date_trunc('month', l.capture_local_date)::date as month_start,
  count(*)::integer as connection_points
from public.beachhero_connection_ledger l
join public.profiles p on p.id = l.photographer_id
where l.status = 'active'
group by l.photographer_id, p.display_name, date_trunc('month', l.capture_local_date)::date;

grant select on public.beachhero_public_rankings to anon, authenticated;

drop policy if exists referral_tokens_active_prefill_read on public.referral_tokens;

create or replace function public.resolve_referral_token(p_token_hash text)
returns table (
  beach_id uuid,
  beach_slug text,
  surf_drop_id uuid,
  prefill_local_date date,
  photographer_id uuid,
  photographer_display_name text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    t.beach_id,
    b.slug,
    t.surf_drop_id,
    t.prefill_local_date,
    t.photographer_id,
    p.display_name
  from public.referral_tokens t
  join public.beaches b on b.id = t.beach_id
  join public.profiles p on p.id = t.photographer_id
  where t.token_hash = p_token_hash
    and t.status = 'active'
    and t.revoked_at is null
    and t.expires_at > now()
  limit 1;
$$;

revoke all on function public.resolve_referral_token(text) from public;
grant execute on function public.resolve_referral_token(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5: Media moderation — clients cannot self-approve; public bucket gated
-- ---------------------------------------------------------------------------

create or replace function public.media_assets_client_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_trusted_reviewer() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.moderation_status := 'pending';
    if new.storage_bucket is distinct from 'media-private' then
      raise exception 'photographers must upload to media-private until moderation publishes';
    end if;
    if new.visibility = 'public' and new.moderation_status = 'approved' then
      raise exception 'clients cannot publish approved public media directly';
    end if;
    return new;
  end if;

  if new.photographer_id is distinct from old.photographer_id then
    raise exception 'cannot reassign media photographer';
  end if;
  if new.moderation_status is distinct from old.moderation_status then
    raise exception 'only moderators or trusted publishers may change media moderation_status';
  end if;
  if new.storage_bucket is distinct from old.storage_bucket
     and new.storage_bucket = 'media-public' then
    raise exception 'only trusted publishers may move media into media-public';
  end if;
  -- Photographers may request public visibility, but gallery requires approved moderation.
  if new.visibility = 'public'
     and new.moderation_status = 'approved'
     and old.moderation_status is distinct from 'approved' then
    raise exception 'clients cannot self-approve public media';
  end if;

  return new;
end;
$$;

drop trigger if exists media_assets_client_guard on public.media_assets;
create trigger media_assets_client_guard
  before insert or update on public.media_assets
  for each row execute function public.media_assets_client_guard();

drop policy if exists media_assets_owner_all on public.media_assets;
drop policy if exists media_assets_public_read on public.media_assets;

create policy media_assets_owner_select
  on public.media_assets for select
  using (
    photographer_id = auth.uid()
    or public.is_moderator()
    or (
      visibility = 'public'
      and moderation_status = 'approved'
      and status = 'ready'
    )
    or public.surfer_can_view_media(id)
  );

create policy media_assets_owner_insert
  on public.media_assets for insert
  with check (
    (
      photographer_id = auth.uid()
      and public.has_role('photographer')
      and storage_bucket = 'media-private'
      and moderation_status = 'pending'
    )
    or public.is_moderator()
  );

create policy media_assets_owner_update
  on public.media_assets for update
  using (photographer_id = auth.uid() or public.is_moderator())
  with check (
    public.is_moderator()
    or (
      photographer_id = auth.uid()
      and public.has_role('photographer')
    )
  );

create policy media_assets_owner_delete
  on public.media_assets for delete
  using (photographer_id = auth.uid() or public.is_moderator());

create policy media_assets_moderator_publish
  on public.media_assets for update
  using (public.is_moderator())
  with check (public.is_moderator());

-- Storage: media-public is not anonymously CDN-public; only approved objects readable.
update storage.buckets
set public = false
where id = 'media-public';

drop policy if exists media_public_read on storage.objects;
create policy media_public_read_approved
  on storage.objects for select
  using (
    bucket_id = 'media-public'
    and (
      public.is_moderator()
      or auth.uid()::text = (storage.foldername(name))[1]
      or exists (
        select 1
        from public.media_assets m
        where m.storage_bucket = 'media-public'
          and m.storage_path = name
          and m.visibility = 'public'
          and m.moderation_status = 'approved'
          and m.status = 'ready'
      )
    )
  );

drop policy if exists media_public_photographer_write on storage.objects;
create policy media_public_trusted_write
  on storage.objects for insert
  with check (
    bucket_id = 'media-public'
    and public.is_moderator()
  );

drop policy if exists media_public_photographer_update on storage.objects;
create policy media_public_trusted_update
  on storage.objects for update
  using (
    bucket_id = 'media-public'
    and (public.is_moderator() or auth.uid()::text = (storage.foldername(name))[1])
  )
  with check (
    bucket_id = 'media-public'
    and (public.is_moderator() or auth.uid()::text = (storage.foldername(name))[1])
  );
