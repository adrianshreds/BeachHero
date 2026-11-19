-- HERO-81 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261118210000_hero81_media_shakas.sql.
-- Run only as a deliberate release decision, after the app is on a build that
-- does not render shakas (the HERO-81 viewer hides the shaka panel when the
-- summary function is missing, so it also works).
--
-- Effect: drops the shaka functions and the media_shakas table. All shaka rows
-- are lost. No media row, publication receipt, Storage object, ledger or
-- ranking is touched.
begin;
set local lock_timeout = '3s';
drop function if exists public.withdraw_media_shaka(uuid);
drop function if exists public.give_media_shaka(uuid);
drop function if exists public.media_shaka_summary(uuid);
drop function if exists public.media_shaka_summary_for(uuid, uuid);
drop function if exists public.media_shaka_actor();
drop table if exists public.media_shakas;
commit;
