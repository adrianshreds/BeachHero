-- Display name of the Punta Uvita surf beach: "Playa Uvita" becomes "Playa Chamon" (Adrian's wording).
-- Only the name changes. The id stays 'uvita', so media.beach_id, beachhero_private.beach_check_ins.beach_id, links such as
-- /gallery?beach=uvita and /map?beach=uvita, and every capture and check-in keep pointing at the same beach.
-- Every page reads the name from this row (upload picker, gallery, /map, check-ins, profiles, home map).
-- Re-running is harmless; any other beach is untouched.
update public.beaches set name = 'Playa Chamon' where id = 'uvita' and name is distinct from 'Playa Chamon';
