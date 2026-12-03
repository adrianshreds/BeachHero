# BeachHero (scaled-back MVP)

Photographers sign in with an email link and publish surf photos and short clips once, tagged with a beach and a date.
Anyone can browse a beach/date gallery, open a photo or play and seek a clip.
Signed-in viewers can report media, and moderators can hide it. Only the owner can change their own media, and the owner can always delete it, including after a moderator hid it.

This branch replaces the earlier, larger app. That work is preserved in git history and in the
`BeachHero-Legacy` backup repository. Out of scope here: GPS, sessions, hour tracking, ranks,
identity claims and matching.

## Scope (Linear TES-1 to TES-4)

| Issue | What it covers | Where |
| --- | --- | --- |
| TES-1 | Photographer signs in, uploads a photo (JPEG/PNG/WebP) or clip (MP4/WebM/MOV, at most 60 s, 50 MB) with a beach and date, and publishes it once | `/login`, `/settings`, `/upload`, `publish_media()` |
| TES-2 | Anonymous gallery by beach and date, detail page, clip playback with seeking (HTTP range) | `/`, `/gallery`, `/media/[id]`, `/api/media/[id]` |
| TES-3 | Report (signed-in, once per viewer), moderator hide with a reason, audit log, owner-only edit/delete | `/media/[id]`, `/mod`, `hide_media()`, `dismiss_report()` |
| TES-4 | End-to-end journey check | `npm run test:integration` and `npm run test:browser` in CI |

## Layout

- `supabase/migrations/20261202000000_scaled_back_mvp.sql`: tables, RLS, column grants, RPCs, the private `media` bucket and its Storage policies.
- `supabase/tests/scaled_back_mvp.sql`: transactional policy tests (run with `psql -v ON_ERROR_STOP=1`).
- `apps/web`: Next.js 16 App Router app using `@supabase/ssr`. It uses only the publishable/anon key, so every read and write is checked by RLS and Storage policies. No service-role key in the app.

## Run locally

```bash
supabase start            # needs Docker
supabase db reset         # applies the migration and seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/scaled_back_mvp.sql

cd apps/web
cp .env.example .env.local   # fill in API URL and anon/publishable key from `supabase status`
npm ci
npm run dev                  # http://127.0.0.1:3000
```

Checks: `npm run lint`, `npm run typecheck`, `npm test` (offline unit tests), `npm run build`.
The live lifecycle test uses a disposable local Supabase stack, `psql`, and a running app for the
HTTP checks. Automatic table grants are disabled in the local config. Use `DB_URL` from
`supabase status` for the direct database connection that prepares synthetic fixtures.

```bash
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> \
SUPABASE_SERVICE_ROLE_KEY=<service role key, test setup only> \
SUPABASE_DB_URL=<local DB_URL> \
APP_URL=http://127.0.0.1:3000 \
npm run test:integration
```

It uses a synthetic 3 s test-pattern H.264 clip and a test-pattern JPEG from `apps/web/scripts/fixtures`
(regenerate with the commands in `apps/web/scripts/fixtures/README.md`), checks real playback and
seeking with `ffprobe`/`ffmpeg` when they are installed (`REQUIRE_FFPROBE=1` makes them mandatory, as in CI),
and removes every synthetic account and file afterwards with the account cleanup below.

### Mobile browser checks

With the same local app, Supabase and environment variables above, run this from `apps/web`:

```bash
npx playwright install --no-shell chromium
npm run test:browser
```

The guest gallery check opens a fresh 390 × 844 touch browser, uses the gallery form, decodes the photo, and taps
the clip's native Play button and timeline. It verifies that the seek completes and playback advances
afterward. It publishes the existing synthetic JPEG and H.264 fixtures under one temporary account
and removes that account and its media afterward. Use a local test database with no media on Pavones
2000-03-01 or Tamarindo 2000-02-29 so those searches can verify the empty state.

Set `MAILPIT_URL=http://127.0.0.1:54324` to run the 375 × 844 photographer check.
It exercises first and returning email sign-ins with local Mailpit, the callback, password opt-in and
an existing account. It also publishes a synthetic JPEG and opens it in a fresh guest session.
The service-role key is used only by the test process for synthetic fixture setup and cleanup.

## Release email-link sign-in

1. Confirm the target supports Supabase's **Password Verification Attempt** hook. Hosted Supabase
   provides it on Team and Enterprise. Apply `20261203090000_password_login_opt_in.sql` and
   `20261203090100_normalize_disabled_password_grants.sql`. They preserve accounts and password
   hashes and start with no historical password opt-ins.
2. Enable the Email provider and new user signup. Require email confirmation. Set **Site URL** to
   the public origin and allow that exact origin followed by `/auth/callback`. Keep
   `{{ .ConfirmationURL }}` in both the Confirm signup and Magic Link templates so Supabase returns
   a one-time PKCE code. The user must open the link in the browser that requested it.
3. In the Hostinger packaging checkout, build the reviewed source with Next.js
   `output: "standalone"`, the target `NEXT_PUBLIC_SUPABASE_URL` and the target
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or `NEXT_PUBLIC_SUPABASE_ANON_KEY`). Copy
   `.next/static` into the standalone output's `.next/static` and include `public/` if present.
   Pack the standalone app as `runtime/` in `runtime.tgz`. Keep the existing Hostinger launcher
   and package files alongside it in the ZIP. Hostinger builds with `tar -xzf runtime.tgz` and
   starts with `node server.js`.
4. At the approved release, supply the same public connection variables and
   `APP_ORIGIN=https://staging.beachhero.app` to the staging app. `APP_ORIGIN` is server-only
   and runtime-read. For production, use the approved production origin. Switch to the new
   web build and enable both Postgres hooks in the same release window:
   **Password Verification Attempt** `public.beachhero_password_verification` and
   **Custom Access Token** `public.beachhero_access_token`. The local CLI enables both.
5. Before sending real invitations, verify mail delivery and the callback with an approved test
   inbox on the target. Check that anonymous gallery visits still work, that a rejected link can
   be replaced, and that an authenticated photographer can enable and use a password in Settings.

The app checks opt-in before setting password session cookies. The Password Verification Attempt
hook returns the same invalid-credentials response for a disabled password, a wrong password and
an unknown email. The Custom Access Token hook still refuses sessions without opt-in if the
verification hook is missing, but it cannot set the same provider error code. Keep the release on hold
if the target cannot enable both hooks. The token hook also blocks refresh for legacy password-only
sessions without opt-in. Already-issued access tokens can last until expiry. Existing users can
always use an email link and set a new password in Settings.
If rollback requires the old password-first web build, restore it and disable both hooks only
with release approval. Keeping the migrations preserves choices already recorded.

## Deleting media

Owners delete in three steps, all retryable (`apps/web/src/lib/media/delete.ts`):

1. `begin_media_deletion(id)` marks the row (`deleting_at`). It disappears from the gallery, detail
   page, reports and the media route at once, for everyone including moderators.
2. The file is removed through the Storage API (never by deleting `storage.objects` rows directly).
3. `finish_media_deletion(id)` deletes the row only after the database confirms the stored file is gone.
   It refuses while the file still exists, so a failed or skipped Storage step is never reported as success.

If a step fails, the item stays marked and hidden, and My uploads shows **Finish deleting** to retry.
Reports on the item are removed with it. The moderation audit (`moderation_actions`) keeps the media
id and owner id without foreign keys, so it outlives the media and the account.

## Deleting an account (operator only)

`media.owner_id` is `ON DELETE RESTRICT`: an Auth user who still owns media can't be deleted, so files
stay tied to that account during cleanup. Apply the operator account cleanup migration
`20261202040000` before running this script:

```bash
NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run delete-account -- <user uuid>
```

It marks the media and removes the user's files through the Storage API. A service-role-only function
confirms that the folder is empty before it deletes the marked rows. The script then deletes the Auth user.
It is safe to re-run. The script needs explicit read access to the media owner ID and storage path and
permission to run the cleanup functions. These grants also work with automatic table grants disabled.

## Making a moderator

There is no self-service moderator role. Grant it in SQL as the database owner:

```sql
update public.profiles set is_moderator = true where id = '<auth user id>';
```

In **Reports**, use **Finish file move** under **Hides not finished** to finish moving a hidden file.
Use **Older unfinished hides** to work through the queue. Retrying keeps the current queue page open.
Completed hides, items being deleted, and legacy hides without a destination are excluded.
The live lifecycle test with `APP_URL` checks pagination and submits the rendered moderator form.

## Storage links after a hide

BeachHero stops serving an item to visitors on new app requests as soon as a moderator hides it.
Moving the file to its moderator-only path clears the original path at Storage. An earlier signed
Storage link can still work from a provider or browser cache. Signed-link expiry and cache lifetime
are separate. Supabase documents up to 60 seconds for Smart CDN invalidation after an object update
or deletion. That figure does not establish the duration of cached responses after a BeachHero move.
The hosted cache window remains unmeasured. [Supabase Smart CDN](https://supabase.com/docs/guides/storage/cdn/smart-cdn)

For future public delivery that BeachHero can revoke, route all visitor downloads through
`/api/media/[id]`, authorize each request against the current row, and keep the response
`private, no-store`. The current Storage read policies let visitors download published files directly
and mint signed links. Remove those grants together when switching delivery. Keep the bucket private
and use operation-aware Storage policies for owner upload and deletion and moderator relocation.
Use the app for owner and moderator viewing where direct reads would let them issue new signed links.
[Storage access control](https://supabase.com/docs/guides/storage/security/access-control)

One option to validate is a server-only Storage reader with an RLS-scoped identity, using the uncached
S3 endpoint and forwarding byte ranges. Supabase's S3 session-token mode currently requires a legacy
anon key and a user JWT. Project-wide S3 credentials bypass RLS and would expand access substantially.
The app proxy would add traffic and latency, and its credential and configuration would need review.
Earlier Storage links, responses already in flight, and copies already delivered still need to be
accounted for. This change leaves that delivery decision open.
[Supabase Storage cache guidance](https://supabase.com/kb/troubleshooting/storage-private-bucket-files-still-accessible-after-remove-access-or-logout),
[S3 authentication](https://supabase.com/docs/guides/storage/s3/authentication),
[S3 byte-range support](https://supabase.com/docs/guides/storage/s3/compatibility#object-operations)

## Known limits

- The media route streams through the app and buffers the whole object (up to 50 MB) before slicing a range.
- Clip length (60 s) is checked in the browser only. Size and type are also enforced by the bucket.
- Signed-in users can read `owner_id` on published media. Anonymous visitors cannot.
- While a deletion is pending, the owner can still read their own file through the Storage API (needed so the
  Storage API can delete it). Nobody else can, and the app shows nothing.
- Account deletion is an operator script, not a button in the app.
