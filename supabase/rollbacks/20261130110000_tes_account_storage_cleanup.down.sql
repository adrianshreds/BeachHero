-- TES-3 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261130110000_tes_account_storage_cleanup.sql.
-- Run only as a deliberate release decision.
--
-- Effect: accounts can no longer be deleted from the app (it refuses without
-- this table). Stops if any cleanup is still open, because dropping it would
-- lose the only record of which hidden files remain.
begin;
set local lock_timeout = '3s';
drop trigger if exists profiles_record_account_storage_cleanup on public.profiles;
lock table public.account_storage_cleanups in access exclusive mode;
do $$
begin
  if exists (select 1 from public.account_storage_cleanups) then
    raise exception 'open account storage cleanups: finish them before rolling back';
  end if;
end $$;
drop function if exists public.record_account_storage_cleanup();
drop table public.account_storage_cleanups;
commit;
