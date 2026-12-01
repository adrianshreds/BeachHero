-- TES-3: a deleted account's cleanup also finds media created after its
-- deletion was prepared.
--
-- The ids in a cleanup record are read when the deletion is prepared, and again
-- by the profile trigger (20261130110000) when it happens. If that trigger did
-- not run the second time, an upload made and hidden in between was in no record
-- and its hidden original stayed. Every media id is already registered in the
-- transaction that creates it (20261201110000); the owner is now registered with
-- it. Once an account is gone nothing can be created for it, so its registered
-- ids are complete, whatever was prepared and whichever profile trigger ran.
--
-- The owner is forgotten when the account's cleanup is closed. The id is kept.
-- Ids only. No policy, client grant or deletion rule changes.
-- Authored for disposable local / CI stacks. Applying it to a hosted project
-- is a release decision. Rollback: supabase/rollbacks/20261201120000_tes_account_cleanup_late_ids.down.sql

begin;
set local lock_timeout = '3s';

-- Waits for inserts that still use the older function; the backfill sees them.
lock table public.media_assets in share row exclusive mode;

-- Not a foreign key: it must outlive the account until its files are gone.
alter table public.used_media_ids add column if not exists owner_id uuid;
create index if not exists used_media_ids_owner_idx on public.used_media_ids (owner_id) where owner_id is not null;

comment on column public.used_media_ids.owner_id is
  'Whose upload it is, until that account is deleted and its Storage cleanup is closed.';

create or replace function public.register_media_id()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.used_media_ids (media_id, owner_id) values (new.id, new.photographer_id) on conflict do nothing;
  if not found then
    raise exception 'this media id was already used' using errcode = 'unique_violation';
  end if;
  return null;
end;
$$;

-- A legacy hidden original whose record is gone has no known owner.
update public.used_media_ids u set owner_id = m.photographer_id
from public.media_assets m
where m.id = u.media_id and u.owner_id is null;

update public.used_media_ids u set owner_id = c.user_id
from public.account_storage_cleanups c
where u.media_id = any (c.media_ids) and u.owner_id is null;

-- The ids are added to the record, and returned. Never creates a record, so a
-- concurrent retry cannot bring a closed one back.
create or replace function public.account_cleanup_media_ids(p_user_id uuid)
returns uuid[]
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  registered uuid[];
  recorded uuid[];
begin
  -- Fail closed: an upload registered without its owner could be missed.
  if exists (
    select 1 from public.media_assets m
    where m.photographer_id = p_user_id
      and not exists (
        select 1 from public.used_media_ids u where u.media_id = m.id and u.owner_id = p_user_id
      )
  ) then
    raise exception 'account cleanup is not available' using errcode = 'object_not_in_prerequisite_state';
  end if;

  registered := array(select u.media_id from public.used_media_ids u where u.owner_id = p_user_id);
  update public.account_storage_cleanups c
    set media_ids = array(select unnest(c.media_ids) union select unnest(registered))
    where c.user_id = p_user_id
    returning c.media_ids into recorded;
  return coalesce(recorded, registered);
end;
$$;

revoke all on function public.account_cleanup_media_ids(uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_cleanup_media_ids(uuid) to service_role;

comment on function public.account_cleanup_media_ids(uuid) is
  'TES-3: every media id an account ever used, added to its cleanup record if it has one. Service role only.';

-- Only when the cleanup is really over: the account is gone and its upload
-- window has passed. A record removed for any other reason forgets nothing.
create or replace function public.forget_cleaned_account()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if not exists (select 1 from auth.users u where u.id = old.user_id) then
    update public.used_media_ids set owner_id = null where owner_id = old.user_id;
  end if;
  return null;
end;
$$;

revoke all on function public.forget_cleaned_account() from public, anon, authenticated, service_role;

drop trigger if exists account_storage_cleanups_forget_owner on public.account_storage_cleanups;
create trigger account_storage_cleanups_forget_owner
  after delete on public.account_storage_cleanups
  for each row
  when (old.deleted_at <= now() - interval '24 hours')
  execute function public.forget_cleaned_account();

commit;
