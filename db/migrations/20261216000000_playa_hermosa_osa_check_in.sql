-- Check-ins at Playa Hermosa - Osa Peninsula: the catalogue beach between Dominical and Playa Chaman joins the
-- five pilot beaches on the main map (apps/web/src/lib/beach-geography.ts places its pin at the catalogue point).
--
-- * Data only: one existing row's check_in_enabled flag. No schema, function, grant or policy changes; the id
--   and name stay as 20261215000000_catalogue_beaches.sql made them, so every capture, gallery and link keeps
--   pointing at the same beach.
-- * Guarded: it touches only that id, only while the flag is off. On a database without the row (before the
--   catalogue migration) it does nothing, and running it again changes nothing.
-- * Rollback: `update public.beaches set check_in_enabled = false where id = 'playa-hermosa-osa-peninsula-r14207463';`
--   together with the app revert (see DEVELOPMENT.md). Its check-ins are kept, out of the totals.

update public.beaches set check_in_enabled = true
where id = 'playa-hermosa-osa-peninsula-r14207463' and not check_in_enabled;
