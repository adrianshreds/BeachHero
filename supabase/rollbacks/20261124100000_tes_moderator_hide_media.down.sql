-- TES-3 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261124100000_tes_moderator_hide_media.sql.
-- Run only as a deliberate release decision, after the app is on a build that
-- does not offer the moderator hide button (the action reports a failure and
-- changes nothing when the function is missing).
--
-- Effect: drops the function only. Media already hidden stays removed, its
-- publication stays blocked, and every moderation_actions row is kept.
begin;
set local lock_timeout = '3s';
drop function if exists public.moderator_hide_media(uuid, uuid, text);
commit;
