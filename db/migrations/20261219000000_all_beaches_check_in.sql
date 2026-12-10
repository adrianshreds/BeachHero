-- Check-ins at every BeachHero beach: the catalogue beaches added by 20261215000000_catalogue_beaches.sql join the
-- six that already take check-ins, so /map (Beach activity) can show and take check-ins at all 59.
--
-- * Data only: the check_in_enabled flag of rows that have it off. No schema, function, grant or policy changes;
--   guests still only read the totals, and only signed-in users check in through check_in_to_beach.
-- * Guarded: it touches only rows whose flag is off, so running it again changes nothing.
-- * Release order: apply this before the app that offers check-ins at every beach serves traffic.
-- * Rollback: switch the flag back off for every beach but the six earlier ones, together with the app revert
--   (see DEVELOPMENT.md). Their check-ins are kept, out of the totals.

update public.beaches set check_in_enabled = true where not check_in_enabled;
