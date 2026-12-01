-- TES-3 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261201100000_tes_deleted_hidden_path_closed.sql.
-- Run only as a deliberate release decision.
--
-- Effect: an owner could again upload to the old path of a hidden upload they
-- deleted. The recorded paths are kept (no API access), because nothing else
-- remembers them; re-applying the migration closes them again. Paths deleted
-- while rolled back are not recorded.
begin;
set local lock_timeout = '3s';
drop policy if exists media_private_deleted_hidden_path_insert_closed on storage.objects;
drop policy if exists media_private_deleted_hidden_path_update_closed on storage.objects;
drop function if exists public.media_private_path_was_hidden(text);
drop trigger if exists media_assets_record_deleted_hidden_path on public.media_assets;
drop function if exists public.record_deleted_hidden_media_path();
commit;
