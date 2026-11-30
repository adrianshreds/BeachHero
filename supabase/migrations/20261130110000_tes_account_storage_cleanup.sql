-- TES-3: remember what a deleted account still has to have removed from Storage.
--
-- A hidden original lives at `hidden/<media id>/`, so once the media records
-- are gone nothing says which folders belonged to the account. Deleting an
-- account cascades to its media records; this trigger records every media id
-- the account has at that moment, in the same transaction.
--
-- Complete under concurrency: a BEFORE DELETE row trigger runs after the
-- profile row is locked for deletion. A media insert holds FOR KEY SHARE on
-- that row (its foreign key), so an insert that got there first is committed
-- and visible to the query below, and a later one fails because the profile is
-- gone. No media record, and so no moderator hide, can start after the commit.
--
-- Fires for every way a profile is deleted (the app's action or the Auth admin
-- API). Server code removes the files through the Storage API and only then
-- closes the record, so an interrupted or failed cleanup stays listed here for
-- a retry. Holds ids only. Service role only: no client grant, no policy.
--
-- Authored for disposable local / CI stacks. Applying it to a hosted project
-- is a release decision. Rollback: supabase/rollbacks/20261130110000_tes_account_storage_cleanup.down.sql

create table public.account_storage_cleanups (
  -- Not a foreign key: the record must outlive the account.
  user_id uuid primary key,
  media_ids uuid[] not null default '{}',
  deleted_at timestamptz not null default now(),
  -- When Storage must next be cleared and confirmed. Starts due; the first
  -- confirmed sweep moves it past the upload window, the next one closes it.
  check_after timestamptz not null default now()
);

create index account_storage_cleanups_due_idx on public.account_storage_cleanups (check_after);

alter table public.account_storage_cleanups enable row level security;
revoke all on table public.account_storage_cleanups from public, anon, authenticated, service_role;
-- Rows are created by the trigger only.
grant select, update, delete on table public.account_storage_cleanups to service_role;

comment on table public.account_storage_cleanups is
  'TES-3: Storage still to be removed and confirmed for deleted accounts (ids only). Service role only; closed after a confirmed sweep.';

create or replace function public.record_account_storage_cleanup()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  insert into public.account_storage_cleanups (user_id, media_ids)
  values (
    old.id,
    coalesce((select array_agg(m.id) from public.media_assets m where m.photographer_id = old.id), '{}')
  )
  on conflict (user_id) do update
    set media_ids = array(
          select unnest(account_storage_cleanups.media_ids)
          union
          select unnest(excluded.media_ids)
        ),
        deleted_at = now(),
        check_after = now();
  return old;
end;
$$;

revoke all on function public.record_account_storage_cleanup() from public, anon, authenticated, service_role;

drop trigger if exists profiles_record_account_storage_cleanup on public.profiles;
create trigger profiles_record_account_storage_cleanup
  before delete on public.profiles
  for each row execute function public.record_account_storage_cleanup();
