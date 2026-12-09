-- Display names of two clip beaches follow the beach list Adrian supplied:
--   dominical: "Playa Dominical" becomes "Dominical"
--   uvita:     "Playa Chamon" becomes "Playa Chaman". The wording is backed by open geographic sources: OpenStreetMap's
--              Calle Playa Chamán (way 253891108) and Camino a Playa Chamán (way 269464170) lead to this shore, and the
--              Marino Ballena park brochure calls it "Playa Colonia o Chamán".
-- This replaces the earlier "Playa Chamon" wording from 20261212000000_playa_chamon_display_name.sql.
-- Only the names change. The ids stay 'dominical' and 'uvita', so media.beach_id, beachhero_private.beach_check_ins.beach_id,
-- links such as /gallery?beach=uvita and /map?beach=dominical, and every capture and check-in keep pointing at the same beach.
-- Re-running is harmless; any other beach is untouched.
update public.beaches set name = 'Dominical' where id = 'dominical' and name is distinct from 'Dominical';
update public.beaches set name = 'Playa Chaman' where id = 'uvita' and name is distinct from 'Playa Chaman';
