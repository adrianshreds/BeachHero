# Agent notes

- Scope is the shipped MVP (see README and DEVELOPMENT.md): email-code sign-in with one account for downloading and publishing; photos and clips of at most 20 s published by beach and date; guest gallery and playback; the 59 placed beaches on `/` and `/map` with check-ins and Shakas; public profiles with pins and 30-day Capture activity; reports, moderator hide and unhide, and the operator's post-publish hide (`scripts/moderate-media.mts`); English and Spanish (es-CR). Location tracking, logged sessions, ranks and leaderboards, identity claims and matching people to footage are out of scope.
- Every permission lives in Postgres: RLS, column grants and SECURITY DEFINER functions in `db/migrations`, plus the policies on the `storage.objects` registry of the private `media` bucket. The app's data login (`bh_app`) switches to `anon`, `authenticated` or `beachhero_media_reader` per call; never give it `service_role` or object ownership.
- Change the schema with a new migration and extend `db/tests/scaled_back_mvp.sql` (and `apps/web/scripts/hostinger.integration.mts`) with it.
- Files live only behind `apps/web/src/lib/storage` and are named by object id; never build a path from user input.
- Use synthetic test data only. Never deploy, change DNS or touch production from a test or tool.
