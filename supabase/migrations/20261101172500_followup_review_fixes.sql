-- HERO-5 follow-up review of hardening commit 238e465.
-- 1) Approved media-public Storage objects: moderator/trusted only
-- 2) Lock approved media provenance metadata
-- 3) Profile privacy + SurfHero public rankings visibility

-- ---------------------------------------------------------------------------
-- 1: Storage — photographers cannot overwrite/delete reviewed public objects
-- ---------------------------------------------------------------------------

drop policy if exists media_public_trusted_update on storage.objects;
create policy media_public_trusted_update
  on storage.objects for update
  using (
    bucket_id = 'media-public'
    and public.is_moderator()
  )
  with check (
    bucket_id = 'media-public'
    and public.is_moderator()
  );

drop policy if exists media_public_photographer_delete on storage.objects;
drop policy if exists media_public_trusted_delete on storage.objects;
create policy media_public_trusted_delete
  on storage.objects for delete
  using (
    bucket_id = 'media-public'
    and public.is_moderator()
  );

-- Owner may still read their own folder objects; public reads require approval.
-- Keep media_public_trusted_write (moderator insert only) from prior migration.

-- ---------------------------------------------------------------------------
-- 2: Approved media_assets provenance is immutable for clients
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
  if new.visibility = 'public'
     and new.moderation_status = 'approved'
     and old.moderation_status is distinct from 'approved' then
    raise exception 'clients cannot self-approve public media';
  end if;

  -- After approval / public publication, lock scoring and gallery provenance.
  if old.moderation_status = 'approved'
     or old.storage_bucket = 'media-public' then
    if new.beach_id is distinct from old.beach_id
       or new.capture_local_date is distinct from old.capture_local_date
       or new.capture_taken_at is distinct from old.capture_taken_at
       or new.storage_path is distinct from old.storage_path
       or new.storage_bucket is distinct from old.storage_bucket
       or new.surf_drop_id is distinct from old.surf_drop_id
       or new.media_type is distinct from old.media_type
       or new.visibility is distinct from old.visibility then
      raise exception 'approved media provenance fields are immutable without trusted re-review';
    end if;
    if new.status is distinct from old.status
       and new.status not in ('removed') then
      raise exception 'clients may only request removal of approved media, not alter gallery status freely';
    end if;
  end if;

  return new;
end;
$$;

drop policy if exists media_assets_owner_delete on public.media_assets;
create policy media_assets_owner_delete
  on public.media_assets for delete
  using (
    public.is_moderator()
    or (
      photographer_id = auth.uid()
      and moderation_status = 'pending'
      and storage_bucket = 'media-private'
    )
  );

-- ---------------------------------------------------------------------------
-- 3: Profile privacy + public SurfHero rankings
-- ---------------------------------------------------------------------------

drop policy if exists profiles_select_own_or_public_display on public.profiles;
create policy profiles_select_own
  on public.profiles for select
  using (id = auth.uid() or public.is_moderator());

-- Allowlisted public projection only (no matching_opt_in / password UX flags).
create or replace view public.profiles_public
with (security_invoker = false)
as
select
  p.id,
  p.display_name,
  p.avatar_path,
  case
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id and ur.role = 'photographer'
    ) then 'photographer'::public.app_role
    when exists (
      select 1 from public.user_roles ur
      where ur.user_id = p.id and ur.role = 'surfer'
    ) then 'surfer'::public.app_role
    else p.primary_role
  end as public_role
from public.profiles p
where
  exists (
    select 1
    from public.media_assets m
    where m.photographer_id = p.id
      and m.visibility = 'public'
      and m.moderation_status = 'approved'
      and m.status = 'ready'
  )
  or exists (
    select 1
    from public.surfhero_monthly_standings s
    where s.surfer_id = p.id
      and s.eligible_minutes > 0
  );

grant select on public.profiles_public to anon, authenticated;

-- SurfHero leaderboard must remain visible to guests even when profile rows
-- are private (security_invoker previously hid non-photographer surfers).
create or replace view public.surfhero_public_rankings
with (security_invoker = false)
as
select
  s.beach_id,
  b.slug as beach_slug,
  s.month_start,
  s.surfer_id,
  p.display_name,
  s.eligible_minutes
from public.surfhero_monthly_standings s
join public.beaches b on b.id = s.beach_id
join public.profiles p on p.id = s.surfer_id
where b.is_public
  and s.eligible_minutes > 0;

grant select on public.surfhero_public_rankings to anon, authenticated;

-- Keep BeachHero rankings on the same trust model.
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

comment on view public.profiles_public is
  'Public profile projection: display fields only; never matching_opt_in or password UX flags.';
comment on view public.surfhero_public_rankings is
  'Guest-readable SurfHero standings; security_invoker=false so private profiles do not hide ranks.';
