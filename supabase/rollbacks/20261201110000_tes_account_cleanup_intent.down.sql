-- TES-3 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261201110000_tes_account_cleanup_intent.sql.
-- Run only as a deliberate release decision. Run it before the rollback of
-- 20261130110000.
--
-- Effect: accounts can no longer be deleted from the app (it refuses without
-- prepare_account_storage_cleanup), and open cleanups cannot be run. Media ids
-- could be used again, so do not run an older app's cleanup while rolled back.
-- Intents of accounts that still exist are dropped; those of accounts that are
-- gone become ordinary open records. The registered ids are kept, because
-- nothing else remembers them; re-applying adds the ids used since.
begin;
set local lock_timeout = '3s';
drop function if exists public.prepare_account_storage_cleanup(uuid);
drop function if exists public.due_account_storage_cleanups(uuid, integer);
drop trigger if exists media_assets_register_id on public.media_assets;
drop trigger if exists media_assets_keep_identity on public.media_assets;
drop function if exists public.register_media_id();
drop function if exists public.keep_media_identity();
lock table public.account_storage_cleanups in access exclusive mode;
delete from public.account_storage_cleanups c
  where c.deleted_at is null and exists (select 1 from auth.users u where u.id = c.user_id);
update public.account_storage_cleanups set deleted_at = now(), check_after = now() where deleted_at is null;
alter table public.account_storage_cleanups alter column deleted_at set not null;
commit;
