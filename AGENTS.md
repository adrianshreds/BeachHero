# Agent notes

- Scope is Linear TES-1 to TES-4 only (see README). GPS, sessions, hours, ranks, identity claims and matching are out of scope.
- Every permission lives in Postgres: RLS, column grants and SECURITY DEFINER functions in `db/migrations`, plus the policies on the `storage.objects` registry of the private `media` bucket. The app's data login (`bh_app`) switches to `anon`, `authenticated` or `beachhero_media_reader` per call; never give it `service_role` or object ownership.
- Change the schema with a new migration and extend `db/tests/scaled_back_mvp.sql` (and `apps/web/scripts/hostinger.integration.mts`) with it.
- Files live only behind `apps/web/src/lib/storage` and are named by object id; never build a path from user input.
- Use synthetic test data only. Never deploy, change DNS or touch production from a test or tool.
