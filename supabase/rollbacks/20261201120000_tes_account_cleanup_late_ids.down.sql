-- TES-3 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261201120000_tes_account_cleanup_late_ids.sql.
-- Run only as a deliberate release decision. Run it before the rollback of
-- 20261201110000.
--
-- Effect: accounts can no longer be deleted from the app (it refuses without
-- account_cleanup_media_ids), and open cleanups cannot be run. Existing records
-- first receive every id registered for their account; the owners are then
-- dropped. The ids stay registered, and re-applying adds the owners of existing
-- media and records again.
begin;
set local lock_timeout = '3s';
lock table public.media_assets in share row exclusive mode;
drop trigger if exists account_storage_cleanups_forget_owner on public.account_storage_cleanups;
drop function if exists public.forget_cleaned_account();
drop function if exists public.account_cleanup_media_ids(uuid);
update public.account_storage_cleanups c
  set media_ids = array(
    select unnest(c.media_ids) union select u.media_id from public.used_media_ids u where u.owner_id = c.user_id
  );
-- As in 20261201110000.
create or replace function public.register_media_id()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.used_media_ids (media_id) values (new.id) on conflict do nothing;
  if not found then
    raise exception 'this media id was already used' using errcode = 'unique_violation';
  end if;
  return null;
end;
$$;
drop index if exists public.used_media_ids_owner_idx;
alter table public.used_media_ids drop column if exists owner_id;
commit;
