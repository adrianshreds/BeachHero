-- HERO-10: sticky Surf Drop capture lock after public review submission.
-- Returning media to private must not unlock capture date/window provenance.

alter table public.surf_drops
  add column if not exists capture_locked_at timestamptz;

comment on column public.surf_drops.capture_locked_at is
  'Set when linked media first enters public review or approval; irreversible for ordinary clients.';

-- Backfill drops that already have public-review or approved media.
update public.surf_drops d
set capture_locked_at = coalesce(d.capture_locked_at, now())
where d.capture_locked_at is null
  and exists (
    select 1
    from public.media_assets m
    where m.surf_drop_id = d.id
      and (
        m.visibility = 'public'
        or m.moderation_status = 'approved'
      )
  );

create or replace function public.surf_drop_capture_is_locked(p_drop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.surf_drops d
    where d.id = p_drop_id
      and d.capture_locked_at is not null
  )
  or exists (
    select 1
    from public.media_assets m
    where m.surf_drop_id = p_drop_id
      and (
        m.moderation_status = 'approved'
        or m.visibility = 'public'
      )
  );
$$;

revoke all on function public.surf_drop_capture_is_locked(uuid) from public;
grant execute on function public.surf_drop_capture_is_locked(uuid) to authenticated;

create or replace function public.surf_drops_capture_lock_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.is_trusted_reviewer() then
    return new;
  end if;

  -- Once set, ordinary clients cannot clear the sticky review lock marker.
  if old.capture_locked_at is not null then
    new.capture_locked_at := old.capture_locked_at;
  end if;

  if tg_op = 'UPDATE'
     and (
       new.capture_local_date is distinct from old.capture_local_date
       or new.capture_start_at is distinct from old.capture_start_at
       or new.capture_end_at is distinct from old.capture_end_at
       or new.beach_id is distinct from old.beach_id
     )
     and public.surf_drop_capture_is_locked(old.id) then
    raise exception
      'surf drop capture provenance is locked while linked media is under review or published';
  end if;

  return new;
end;
$$;

drop trigger if exists surf_drops_capture_lock_guard on public.surf_drops;
create trigger surf_drops_capture_lock_guard
  before update on public.surf_drops
  for each row execute function public.surf_drops_capture_lock_guard();

-- When media enters public review or approval, stamp the parent drop lock.
create or replace function public.media_assets_mark_drop_capture_locked()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.surf_drop_id is null then
    return new;
  end if;

  if new.visibility = 'public' or new.moderation_status = 'approved' then
    update public.surf_drops
    set capture_locked_at = coalesce(capture_locked_at, now())
    where id = new.surf_drop_id
      and capture_locked_at is null;
  end if;

  return new;
end;
$$;

drop trigger if exists media_assets_mark_drop_capture_locked on public.media_assets;
create trigger media_assets_mark_drop_capture_locked
  after insert or update of visibility, moderation_status, surf_drop_id
  on public.media_assets
  for each row execute function public.media_assets_mark_drop_capture_locked();

comment on function public.surf_drop_capture_is_locked(uuid) is
  'True when the drop has a sticky capture_locked_at or currently linked public/approved media.';
comment on function public.media_assets_mark_drop_capture_locked() is
  'Stamps irreversible surf_drops.capture_locked_at when media enters public review or approval.';
