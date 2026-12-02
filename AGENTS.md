# Agent notes

- Scope is Linear TES-1 to TES-4 only (see README). GPS, sessions, hours, ranks, identity claims and matching are out of scope.
- Every permission lives in Postgres: RLS, column grants and SECURITY DEFINER RPCs in `supabase/migrations`, plus Storage policies on the private `media` bucket. The web app uses only the publishable key; do not add a service-role client to app code.
- Change the schema with a new migration and extend `supabase/tests/scaled_back_mvp.sql` and `apps/web/scripts/mvp.integration.mts` with it.
- Use synthetic test data only.
