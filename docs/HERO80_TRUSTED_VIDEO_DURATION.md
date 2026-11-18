# HERO-80: trusted server video duration on every path to ready or public

Status: draft implementation, stacked on HERO-43 (PR #66). Tested on
disposable stacks only. Merge, hosted migration and deployment are separate
release decisions for Adrian.

## What changes

HERO-43 measured stored video bytes in the Studio server actions, but an
authenticated client could still call `finalize_media_upload` or
`publish_owned_media` directly and skip that check. HERO-80 moves the decision
into the database:

1. The server downloads the stored bytes and measures the longest track
   (exact rational: `units <= 20 * timescale`; exactly 20 s passes, one tick
   over is refused).
2. It reads the Storage object identity `(id, version)` before and after the
   download. If they differ, nothing is recorded and the user is told to retry.
3. It records the measurement through `record_video_duration_verification`
   (service_role only). The database re-checks id, version and size under a
   row lock and refuses anything over 20 s.
4. `finalize_media_upload`, `publish_owned_media`, a trigger on direct
   `ready` / approved+public writes, and `public_media_eligible` all require a
   measurement bound to the object stored right now. Photos are unaffected.

Supabase Storage gives every upload and overwrite a new random `version`, so
any replacement after measurement (owner upsert, delete + re-upload, trusted
rewrite) leaves the binding stale and the video fails closed.

| Path | Before HERO-80 | After |
| --- | --- | --- |
| Studio finalize / publish action | app-path check (HERO-43) | measured + recorded, DB enforces |
| Direct `finalize_media_upload` RPC | no duration check | refused without current binding |
| Direct `publish_owned_media` RPC | no duration check | refused without current binding |
| Trusted/moderator direct table write to ready or approved+public | no check | trigger refuses without binding |
| Bytes replaced after publication | stayed eligible if size/MIME matched | eligibility ends (version changed) |

## Files

- `supabase/migrations/20261118200000_hero80_trusted_video_duration.sql`
- `supabase/rollbacks/20261118200000_hero80_trusted_video_duration.down.sql`
- `apps/web/src/lib/media/trusted-video-duration.ts` (measure, bind, record)
- `apps/web/src/lib/media/video-duration.ts` (returns exact units/timescale)
- `apps/web/src/app/actions/studio.ts` (uses the trusted path)
- Tests: `apps/web/scripts/trusted-video-duration.test.mts` (offline),
  `supabase/tests/video_duration_verification.sql` (SQL, disposable DB),
  `apps/web/scripts/video-duration.integration.mts` (real Auth + Storage),
  CI rollback rehearsal step in `.github/workflows/supabase.yml`.

## Existing data

- Nothing is rewritten or deleted: media rows, publication receipts and
  Storage objects are untouched.
- Videos that are publicly eligible when the migration runs get a
  `legacy_public` binding to their exact current object. They stay public.
  That binding never satisfies finalize or publish, and any replacement of
  those bytes ends eligibility.
- Ready-but-unpublished historical videos stay ready and private. The Studio
  publish action measures them first; anything over 20 s is refused and kept.
- Uploads still in `uploading` are finalized normally by the Studio action.

## Rollout order (when approved)

1. Make sure `SUPABASE_SERVICE_ROLE_KEY` is set on the web server. Without it,
   video finalize/publish fail closed with a retry message; photos still work.
   Not verified for the hosted environment.
2. Deploy the app. Until the migration runs, the identity function is missing
   (PostgREST `PGRST202`) and the app keeps the HERO-43 check, so this order is
   safe.
3. Apply the migration. It takes `lock_timeout = 3s`; retry if it times out.
   PostgREST reloads its schema cache on DDL.
4. Spot-check: a 20 s synthetic video finalizes and publishes; a direct
   `finalize_media_upload` RPC on an unmeasured video is refused.

Migration first, app second is not safe: the old app never records a
measurement, so every new video would be refused until the app deploys.

## Rollback

Run `supabase/rollbacks/20261118200000_hero80_trusted_video_duration.down.sql`
as one transaction. It restores the exact pre-HERO-80 bodies of the three
functions, drops the trigger, helpers and the verification table, and touches
no media or Storage data. The current app keeps working after rollback (it
falls back to the HERO-43 check). Effect: the direct-RPC gap returns.
CI rehearses down, verify, re-apply and verify the backfill on every run.

## Residual risks and limits

- A trusted move of a published video into another bucket may change its
  Storage version. It then fails closed (not public) until re-measured.
- The overwrite-after-ready guard is the existing Storage policy. If a
  concurrent overwrite ever slipped past it, the version change still ends
  eligibility and blocks publication; the row stays ready and private.
- Each finalize and publish downloads the stored video (up to 50 MiB) on the
  server, as in HERO-43.
- Fragmented MP4 and unparseable files stay refused (unverifiable).
- The duration rule is enforced at ready and publication time. Bytes are never
  trimmed or transcoded.
