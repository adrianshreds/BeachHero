-- TES-3 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261124110000_tes_hidden_media_path_closed.sql.
-- Run only as a deliberate release decision.
--
-- Effect: drops the two restrictive Storage policies and their helper. Hidden
-- originals already moved to hidden/<media id>/ stay there; nothing is
-- deleted. Afterwards an owner could again upload to a hidden item's vacated
-- path in their own folder.
begin;
set local lock_timeout = '3s';
drop policy if exists media_private_hidden_path_insert_closed on storage.objects;
drop policy if exists media_private_hidden_path_update_closed on storage.objects;
drop function if exists public.media_private_path_is_hidden(text);
commit;
