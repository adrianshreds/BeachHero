-- HERO-10: lock Surf Drop capture provenance in PostgreSQL when linked media
-- is under public review or moderation-approved. Ordinary clients cannot bypass
-- via direct authenticated API updates.

create or replace function public.surf_drop_capture_is_locked(p_drop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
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

comment on function public.surf_drop_capture_is_locked(uuid) is
  'True when any linked media is public (under review) or moderation-approved.';
comment on function public.surf_drops_capture_lock_guard() is
  'Blocks client updates to Surf Drop capture date/window/beach once linked media is reviewed or public.';
