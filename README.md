# BeachHero (scaled-back MVP)

Photographers sign in with an email link and publish surf photos and short clips once, tagged with a beach and a date.
Anyone can browse a beach/date gallery, open a photo or play and seek a clip. The same BeachHero account can download published captures and publish new ones.
Signed-in viewers can report media, and moderators can hide it. Only the owner can change their own media, and the owner can always delete it, including after a moderator hid it.

This branch replaces the earlier, larger app. That work is preserved in git history and in the
`BeachHero-Legacy` backup repository. Out of scope here: GPS, sessions, hour tracking, ranks,
identity claims and matching.

## Scope (Linear TES-1 to TES-4)

| Issue | What it covers | Where |
| --- | --- | --- |
| TES-1 | Photographer signs in, uploads a photo (JPEG/PNG/WebP) or clip (MP4/WebM/MOV, at most 20 s and 150 MB) with a beach and date, and publishes it once | `/login`, `/settings`, `/upload`, `publish_media()` |
| HERO-2 | Coastal landing page with a surf hero, six newest published captures, and **Find my footage** into the gallery | `/` |
| TES-2 | Anonymous gallery by beach and date, detail page, clip playback with seeking (HTTP range) | `/`, `/gallery`, `/media/[id]`, `/api/media/[id]` |
| TES-3 | Report (signed-in, once per viewer), moderator hide with a reason, audit log, owner-only edit/delete | `/media/[id]`, `/mod`, `hide_media()`, `dismiss_report()` |
| TES-4 | End-to-end journey check | `npm run test:integration`, `npm run test:browser` and `npm run test:browser:beach` in CI |

The landing hero uses the newest public photo. Its responsive editorial fallback is "Riding the rolling wave" by Austin Neill ([CC0 source](https://commons.wikimedia.org/wiki/File:Riding_the_rolling_wave_(Unsplash).jpg)). It is credited on the page and does not create a capture or appear in search.

## Layout

- `supabase/migrations/20261202000000_scaled_back_mvp.sql`: tables, RLS, column grants, RPCs, the private `media` bucket and its Storage policies.
- `supabase/tests/scaled_back_mvp.sql`: transactional policy tests (run with `psql -v ON_ERROR_STOP=1`).
- `apps/web`: Next.js 16 App Router app using `@supabase/ssr`. Its API key is publishable. RLS and Storage policies apply to viewer sessions and the app's scoped media reader.

## Better Auth prototype

This branch has a separate loopback-only setup. Use [the Better Auth preview instructions](apps/web/scripts/better-auth-preview.md) for its app, inbox, and tests. The original Supabase Auth setup below remains useful for the native fixtures.

## Run locally

```bash
supabase start            # needs Docker
supabase db reset         # applies the migration and seed
psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f supabase/tests/scaled_back_mvp.sql

cd apps/web
cp .env.example .env.local   # fill in API URL and anon/publishable key from `supabase status`
npm ci
reader_dir=$(mktemp -d)
SUPABASE_SERVICE_ROLE_KEY="${service_key:?set service_key from local supabase status}" \
  node --env-file=.env.local --experimental-strip-types scripts/create-media-reader-fixture.mts "$reader_dir/reader.env"
source "$reader_dir/reader.env"
npm run dev                  # http://127.0.0.1:3000
```

The fixture provisioner accepts only a loopback Supabase URL. It creates a dedicated synthetic
reader and writes its credentials to a private file. The app uses those credentials and the
publishable key. Keep the service-role key in the fixture and cleanup commands only.

Checks: `npm run lint`, `npm run typecheck`, `npm test` (offline unit tests), `npm run build`.
The live lifecycle test uses a disposable local Supabase stack, `psql`, and a running app for the
HTTP checks. Source the same reader environment before running it. Automatic table grants are
disabled in the local config. Use `DB_URL` from `supabase status` for the direct database
connection that prepares synthetic fixtures.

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
and removes its synthetic accounts and files afterward with the account cleanup below. The separate
reader remains available to the local preview until you discard its stack.

### Upload limits and public copies

Clips accept at most **150,000,000 bytes** (150 MB) and 20 seconds. Photos retain the
52,428,800-byte limit (50 MiB). Profile photo limits are separate. The browser prechecks each
file. The app verifies the declared byte count before streaming and verifies the received count
during streaming. Storage checks the kind-specific limit on admission and on its final write.
The private bucket and the local Storage service both cap uploads at 150,000,000 bytes.

Publication measures the exact stored clip. An AAC encoder can round the last frame up by less
than one frame (up to 128 ms) beyond the audio track's declared presentation. That unpresented
padding is excluded. A real presentation or declared timeline over 20 seconds is refused.

The original stays private. The public copy for viewing and downloads is re-encoded from the
exact Storage version and published only after its MIME, length, and revision are recorded.
Photos use WebP and preserve rotation and transparency. Clips use H.264 MP4 and AAC where audio
exists. Camera rotation is applied to the pixels. Extra audio, subtitles, data, cover art,
chapters, and source metadata are not copied. Public photos are limited to 4096 pixels on the
long side and public clips fit within 1920 × 1920. Beach, date, and caption entered into the app
remain visible with the capture.

Apply `20261206120000_private_originals_public_renditions.sql` together with a delivery build
that uses `public.published_media_rendition(uuid)`. The reader cannot get the original, even
if an older app asks for it. Existing public records preserve IDs and published dates. Their
bytes are unavailable until **Prepare public copy** in **My uploads** succeeds. A failed
attempt leaves the media eligible for retry when the original is usable. Review the number
of existing unprepared items with the operator backfill before hosted rollout. A rollback
target needs to continue serving validated copies only.

The publication worker uses one slot project-wide and reads only the exact version and strong
entity tag. Clip processing needs Node 22, `bwrap`, `prlimit`, FFprobe and FFmpeg (with libx264
and AAC), writable temporary space and Linux namespaces. Its isolated input probe has a 2 GiB
address-space cap, a 512 MiB FFprobe sub-limit and a 12-second timeout. Clip transcoding has a
1.5 GiB address-space cap, a 45-second CPU cap and a 75-second wall-clock timeout. An unavailable
worker leaves an upload private and retryable.

On hosted Supabase, the global limit must allow 150,000,000 bytes, the bucket limit must be
150,000,000 bytes, and bucket history must stay disabled. Verify the provider plan, reverse proxy
request-size and timeout rules, exact-version Storage API, and both Storage admission checks in
staging. No operator credential is needed in the app. See [Supabase Storage upload limits](https://supabase.com/docs/guides/storage/uploads/file-limits).


### Preparing existing publications

Apply `20261206121000_legacy_media_backfill.sql` after the rendition migration. In the isolated
preview database, provision a separate login named `bh_legacy_backfill` and grant it
`beachhero_legacy_backfill`. Set `BEACHHERO_BACKFILL_DB_URL` securely to that login on the same
preview that provides the existing private app environment. The app's own database login
does not receive the backfill grant. The command currently validates the disposable loopback
gateway and database pairing. Production execution needs a validated hosted identity gateway
and separate rollout authorization.

From `apps/web` run:

```bash
npm --silent run backfill-public-media -- --check-coverage > coverage-before.jsonl
npm --silent run backfill-public-media -- --limit 100
npm --silent run backfill-public-media -- --apply --limit 100 > apply-001.jsonl
npm --silent run backfill-public-media -- --apply --after <nextAfter> --limit 100 > apply-002.jsonl
npm --silent run backfill-public-media -- --check-coverage > coverage-after.jsonl
```

Apply processes one capture at a time using the existing worker limits and preserves the
publication record, original file, and publish date. It processes compatible legacy clips
over 20 seconds and skips verified copies. The default dry run previews only one batch.
Keep each apply report. Its `built`, `skipped`, and `failed` counts describe that batch.
Advance with `nextAfter` while a cursor is returned. A deterministic failure, such as a
damaged image, needs a repair or a recorded exception. Investigate temporary failures before
making another apply attempt. Preserve the capture ID and reason for any unresolved failure.

Dry run and coverage require only the separate operator database login. Coverage starts at
the beginning of the catalog on every run and reads one database snapshot. It counts each
published, non-deleting capture once, including captures excluded from apply because their
account is missing or inactive. Readiness uses the same validated Storage object and
revision check as public delivery. Exit 0 with a final coverage summary means zero
outstanding. Exit 1 with a summary means some captures are outstanding. Exit 2 means
coverage could not be determined.

Keep any exceptions alongside the final audit using only the capture ID, kind, and reason.
`known_unavailable` reports a condition observed in the snapshot, such as a missing original.
`queued_or_unknown` means the original's stored metadata looks compatible and no verified
copy is ready. It can include captures that failed to decode. Match the IDs to your apply
reports for the known processing failures and their deterministic or transient classification.

## Mobile browser checks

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
The landing page check can reuse a stack that still holds earlier published media, provided nothing
else publishes while it runs.

Set `MAILPIT_URL=http://127.0.0.1:54324` to run the 375 × 844 photographer check.
It exercises first and returning email sign-ins with local Mailpit, the callback, password opt-in and
an existing account. It also publishes a synthetic JPEG and opens it in a fresh guest session.
The service-role key is used only by the test process for synthetic fixture setup and cleanup.

## Production release

Follow the [hosted runtime guide](apps/web/scripts/hosted-release.md) for the current Better Auth build, private media publication, and HTTPS beachhero.app deployment. The older Supabase sign-in procedure below applies to the earlier native-only build.

## Earlier native email-link release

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
Before direct Storage access closes, a rollback to the old password-first build and disabling
both hooks require release approval. Keeping the migrations preserves choices already recorded.
After direct access closes, any fallback build must support the active scoped reader and keep
the Auth configuration it needs. Published photos and clips fail to load if the fallback
cannot sign in that reader and serve its media.

## Deleting media

Owners delete in three steps, all retryable (`apps/web/src/lib/media/delete.ts`):

1. `begin_media_deletion(id)` marks the row (`deleting_at`). It disappears from the gallery, detail
   page, reports and the media route at once, for everyone including moderators.
2. The original and any public copy are removed through the Storage API (never by deleting `storage.objects` rows directly).
3. `finish_media_deletion(id)` deletes the row only after the database confirms the stored file is gone.
   It refuses while the file still exists, so a failed or skipped Storage step is never reported as success.

If a step fails, the item stays marked and hidden, and My uploads shows **Finish deleting** to retry.
Reports on the item are removed with it. The moderation audit (`moderation_actions`) keeps the media
id and owner id without foreign keys, so it outlives the media and the account.

## Deleting an account (operator only)

Use the isolated Better Auth lifecycle preview and a synthetic canonical account UUID.

```bash
NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run delete-account -- <canonical uuid>
```

The operator marks the account, revokes sessions and removes its media through the Storage API before
finishing the identities. Moderation audit references survive. Restart the same command after a failed
step. See [the preview setup and deletion details](apps/web/scripts/better-auth-preview.md).

## Making a moderator

There is no self-service moderator role. Grant it in SQL as the database owner:

```sql
update public.profiles set is_moderator = true where id = '<auth user id>';
```

In **Reports**, use **Finish file move** under **Hides not finished** to finish moving a hidden file.
Use **Older unfinished hides** to work through the queue. Retrying keeps the current queue page open.
Completed hides, items being deleted, and legacy hides without a destination are excluded.
The live lifecycle test with `APP_URL` checks pagination and submits the rendered moderator form.

## Published media delivery

BeachHero checks the item's current visibility on every `/api/media/[id]` and
`/api/landing-clip/[id]` request: full, byte range, download and preview, cached or not. Each
request runs two lookups and returns `private, no-store`.

1. `media_delivery_target(id)` runs as the visitor, signed in or not. It returns an opaque delivery
   key, content type, validated length and revision, or no row. Hidden, deleting, unknown and
   not-yours ids all return no row, so they answer the same `404`. A published capture whose public
   rendition is not ready returns `preparing`: the routes answer `503` with `Retry-After` and
   `X-Media-State: preparing`, and never fall back to the original.
2. For a published capture the server-only reader calls `published_media_rendition(id)` and streams
   that rendition from Storage. Public bytes are always the rendition (WebP photo, MP4 clip), for
   guests, other users, owners and moderators alike, and downloads take their type and extension
   from it. Only a draft's owner and moderators reviewing drafts or hidden items read the stored
   file, with their own session.

The app fetches Storage through the authenticated endpoint with a `Range` header, the validated
revision and the caller's credential. It never creates a signed or public URL. The reader's Storage
role permits authenticated downloads of rendition objects of published media that is not being
deleted, and nothing else.
[Supabase Storage custom roles](https://supabase.com/docs/guides/storage/schema/custom-roles),
[Storage operation filters](https://supabase.com/docs/guides/storage/schema/helper-functions)

### Streaming and transfer limits

- A range request asks Storage for exactly those bytes and streams the answer; the app never holds
  the file. `200` streams the whole object, `206` carries `Content-Range`, and an unsatisfiable range
  is `416` with `Content-Range: bytes */length` without contacting Storage. Malformed, reversed,
  and multi-range requests get the full `200`. A 100 byte range of a 150 MB object moves about 100
  bytes.
- Downloads resume. Every response carries an opaque strong `ETag` derived from the rendition's key,
  revision and length (a hash, so it reveals neither the revision nor a path or owner). `Range`
  with `If-Range` and that `ETag` returns the remaining bytes as `206`; a stale or weak validator
  returns the full `200`, so a replaced rendition never splices two versions.
- Storage must answer with the requested range, length and encoding. Otherwise the app answers
  `502` instead of buffering or overfetching, and a missing object is `404`.
- One limiter per server process, shared by both routes, allows 8 transfers and a 96 MiB budget.
  A transfer is charged its length, at most 16 MiB, and a lone transfer is always admitted. A
  refused request gets `503` with `Retry-After: 1`. The slot is held until the stream ends, is
  cancelled or fails, and is also freed when the client disconnects. The 15 second opening timeout
  ends when Storage's headers arrive. A transfer has a deadline of one minute plus one second per
  256 KiB (about 10.5 minutes for 150 MB, never more than 15 minutes); at the deadline the app
  cancels Storage, ends the response and frees the slot once, even if the client never reads
  again. A client that stops reading for 30 seconds is cut the same way. A slower client resumes
  with `Range` and `If-Range`. Remaining limit: eight clients that read slowly but steadily can
  still hold all eight slots until their deadline, and there is no per-address limit. One retry
  is made only for a transient Storage failure before any byte is sent.
- A photo preview reads its source rendition through the same limiter (at most 50 MiB) and is cached
  in memory under the rendition's key and revision, never an owner or path.
- Raise the upload limit above 50 MB only on a build with this streaming. A test fails if the
  delivery routes buffer an object (`scripts/media-delivery.test.mts`).

### What a hide does not recall

A hide or deletion ends delivery on the next app request, because every request is authorized
again. It cannot recall bytes already delivered: a response in flight, a browser or proxy copy, or
a download. The app sends `private, no-store, max-age=0`, so a conforming cache should not keep
copies, and it issues no signed URLs. Links minted earlier by other means (a Storage signed URL from
before this change, or a hosted CDN entry) are outside the app: hiding moves the original and the
rendition's authorization follows publication, but a Smart CDN can keep serving a cached object
until its own expiry, and this repository cannot test that. Verify it on the hosted project
before relying on a hide to revoke previously served media, and purge nothing live without
approval. Original files are never deleted by this change.

Public copy readiness: a published capture is listed, counted and ranked for guests only while it
has a validated public rendition (`media_public_ready(id)`, the same check public delivery uses).
Gallery and homepage lists, the seven-day winner, the 12-hour highlight and a profile's captures
are filtered before ordering, limits and cursors, for every audience including owners and
moderators, and the public credit and reaction summary follow. A legacy or damaged capture (missing,
resized or replaced rendition object) is treated the same way. Its id and date stay: the saved
`/media/[id]` link shows "public copy is being prepared" in English and Spanish, with no player,
image, download, credit or reason, and hidden, deleted and unknown ids stay a plain `404`. Owners
and moderators still read the row (their own policies), so `My uploads` keeps it for recovery.
Adding a Shaka follows the same rule on the server (`set_capture_shaka`): nothing is recorded for a
not-ready capture, so a refused Shaka never appears once the copy is prepared, while earlier
reactions are kept and removal stays possible.
Nothing is deleted or rewritten: once a rendition validates, the capture is eligible everywhere.

Hidden attribution: signed-in visitors read only the public `media` columns. `owner_id`,
`storage_path`, `quarantine_path`, `hidden_by` and the moderation reason are not readable, and
object paths (which contain the owner's account id) never leave the server except to the owner of a
draft and to moderators. Owners list their own captures through `own_media()`. Credit is opt-in
through a public profile and shows a username, never an account id.

### Staged rollout

The migration cutover and reader replacement were rehearsed locally with synthetic media.
Repeat the checks below on the approved target before accepting a hosted release.

From the reviewed checkout root, prepare two temporary work directories that each retain all
prior migration files. Phase 1 ends at `20261203100000`. Phase 2 adds `20261203100100`.

```bash
rollout_dir=$(mktemp -d)
for phase in 1 2; do
  phase_dir="$rollout_dir/phase-$phase"
  last_version=20261203100000
  if [[ "$phase" == 2 ]]; then last_version=20261203100100; fi
  mkdir -p "$phase_dir/supabase/migrations"
  cp supabase/config.toml "$phase_dir/supabase/"
  for migration in supabase/migrations/*.sql; do
    filename=${migration##*/}
    if [[ "${filename%%_*}" > "$last_version" ]]; then continue; fi
    cp "$migration" "$phase_dir/supabase/migrations/"
  done
done
```

Set `TARGET_PROJECT_REF` to the approved project. Start with phase 1 as shown below. Use
`phase-2` only after the playback and fallback checks. Link each directory, compare the local
and target migration history, then preview the push.

```bash
phase_dir="$rollout_dir/phase-1"
supabase --workdir "$phase_dir" link --project-ref "${TARGET_PROJECT_REF:?set the approved project ref}"
supabase --workdir "$phase_dir" migration list --linked
supabase --workdir "$phase_dir" db push --linked --dry-run --skip-vault
```

Require exactly one pending migration in both the history comparison and the dry run.
For phase 1 it must be `20261203100000`. For phase 2 it must be `20261203100100`, with phase 1
visible in target history. If prior versions differ or the pending list differs, stop and reconcile
the reviewed files with the target's recorded history before continuing. After the check and
approval, apply with `supabase --workdir "$phase_dir" db push --linked --skip-vault` and recheck
the target history.

1. After phase 1, provision a dedicated reader as described below. Start the reader-capable web
   build with the project's publishable key and the server-only `SUPABASE_MEDIA_READER_EMAIL`
   and `SUPABASE_MEDIA_READER_PASSWORD`. From a signed-out session, open a synthetic photo and
   seek within a synthetic clip using the app URL. Check the Range response for `206` and
   `Content-Range`. `Cache-Control` must include both `private` and `no-store` and may also
   include `max-age=0`. The local rehearsal used `ffmpeg` to decode a frame after seeking.
2. Before phase 2, retain an independently smoke-tested reader-capable fallback build and its
   working server configuration. The old Coastal ZIP (`656f098`) can serve as a fallback before
   phase 2. After phase 2 it cannot restore published playback because direct Storage access
   has closed.
3. Apply phase 2 only after those checks. Repeat the signed-out photo and seek checks and verify
   that ordinary clients cannot download published objects directly or mint signed links. Check
   owner and moderator operations and operator cleanup before accepting the release.

### Reader replacement and playback recovery

1. For a new reader, sign in by email link and use Settings in that email session to enable its
   generated password. Sign out of the setup session. An Auth operator then assigns
   `beachhero_media_reader` using `auth.admin.updateUserById`. Verify password sign-in and the
   role on the verified token without recording credentials or tokens.
   [Supabase Admin user update](https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid)
2. To replace reader A, provision reader B through the same steps. Start a second app instance
   with B and repeat the signed-out photo and clip seek checks. Switch the active app to B and
   repeat both checks.
3. Before retiring A, verify the actual fallback build can serve a photo and seek a clip
   using B or another reader that will remain active. An Auth operator then demotes A from
   `beachhero_media_reader` to `authenticated` and bans A. Verify that a fresh sign-in for A
   is refused, and confirm that B still signs in and serves photos and clips. Tokens already
   issued to A can remain valid until they expire.
4. If a published item returns `503 Media temporarily unavailable` because the reader is
   missing or its sign-in or token verification fails, restore working reader credentials on
   a compatible build or switch to the smoke-tested reader-capable fallback. Verify signed-out
   photo delivery and clip seeking again. Keep direct Storage access closed during recovery.

A hide immediately removes the item from new guest app requests. Moving the file clears its
original path at Storage. Earlier signed URLs can still return cached bytes, and signed-link
expiry and cache lifetime are separate. The effect on already cached URLs remains unresolved.
Copies already delivered and responses in flight may also outlast a hide.
[Supabase Smart CDN](https://supabase.com/docs/guides/storage/cdn/smart-cdn)

## Landing page

`/` lists six published captures, newest capture date first, then publication time and id, with the
same public filters for every viewer. Cards request `/api/media/[id]?preview=lead|card`: a WebP of
at most 1280 px / 220 KB or 720 px / 100 KB, made on first use from the published rendition, for
photos whose rendition is ready. Every request runs the same visibility, hide and deletion checks as the original and returns
`private, no-store`; only published photos have previews. The server can decode only JPEG, PNG and WebP,
and a file whose real format differs from its stored content type gets no preview (`422`). The server makes two at a time, queues at
most 24 more (then `503`), refuses inputs above 64 megapixels and keeps finished previews in memory
for up to 10 minutes (24 MB in total). Nothing is written to Storage, and a restart empties the cache.
The lead loads with the page and the others when they come on screen. Detail pages show the rendition.
Clips have no stored still, so their cards are labeled tap-to-watch
tiles and request no video. Logo originals and renditions are described in `apps/web/brand/README.md`.

## Capture Shakas

The capture detail shows the total number of active Shakas to guests. A signed-in BeachHero account
can give or remove one Shaka per published capture. The sign-in link returns to the capture.
The database keeps individual reactions private. Retrying an add keeps its original timestamp, and
removing a reaction takes it out of the count. Starting account deletion clears the account's Shakas.
Hiding or beginning deletion of a capture removes it from Shaka reads immediately. Finishing media
deletion removes its reaction rows.

Apply `20261204100000_shaka_reactions.sql` before starting an app build with capture Shakas or a map
build that consumes the highlight. The guest-readable
`public.beach_shaka_highlight(p_beach_id text)` returns zero or one row of
`(media_id uuid, shaka_count bigint)`. It counts still-active reactions in the beach from the
previous 12 hours, including the exact cutoff, on currently public captures. Count ties go to the
most recently published capture, then the lowest media ID. The detail total includes older active
Shakas. To roll back the UI, restore the earlier app build and leave the additive migration and its
reaction data in place.

## Known limits

- A landing preview that is not cached reads its whole source rendition from Storage once (at most 50 MiB).
- The Storage bucket enforces size and type. New clip publications also require the 20-second server measurement.
- While a deletion is pending, the app hides the item, and Storage still permits its authorized deletion.
- Account deletion is an operator script, not a button in the app.

## Public profiles

Accounts opt in under **Settings → Public profile**. Public profiles use a
username chosen by the account holder. Renaming a profile releases the old
username, and capture credits follow the publisher's current username. A
capture credit that predates a rename cannot open the profile of someone who
later claims that username. Only publicly available captures appear on the
profile.

Owners can hide their profile and show it again in Settings. Hiding removes
the public page, photo, and capture credits while retaining the username,
profile edits, account, and footage. Profile photos support JPEG, PNG, and
WebP up to 10 MB and 64 megapixels.

Apply `20261204120000_public_profiles.sql` and
`20261204121000_reversible_public_profiles.sql` before running the app.
The migrations preserve existing accounts and their visibility choices. The app's restricted
database login needs membership in `beachhero_profile_avatar_writer` to save
processed avatars. The migration grants it to an existing preview login and
the preview bootstrap grants it on fresh stacks. The avatar role has no
direct table or Storage grants. The existing account deletion workflow
hides the public profile as soon as deletion begins, then removes the profile
and its avatar when the account deletion finishes.

### Instagram handle and username rules

Settings has one save for username, bio and an optional Instagram handle, a
separate photo editor and separate visibility controls. The handle is optional,
accepts a leading `@`, is stored lowercase without it, and can be removed by
saving it blank. A visible profile shows one outbound link
(`https://www.instagram.com/<handle>/`, opens in a new tab with
`noopener noreferrer nofollow ugc`). The app never contacts Instagram, does not
embed anything from it and does not check that the handle belongs to the
account holder. A hidden profile shows no link and keeps the saved handle.

New or changed usernames are checked on the server in
`beachhero_private.profile_name_check` (English and Costa Rican Spanish terms,
common letter/number swaps, separators, stretched spellings and reserved or
brand/staff-looking names). Stretched spellings are read by general rules: three
or more of a letter count as one, two or three; a doubled vowel and a doubled final
consonant count as one. Ordinary doubled consonants inside a word (penne, putto,
rappe) are judged as written. The Spanish `k`/`c` and `v`/`u` spelling swaps apply
only to Spanish terms, so names such as kunta or cys are not read as English words.
`save_public_profile` is the only authenticated writer, so the direct RPC and the
HTTP route follow the same rule. Names that already exist are never re-judged:
reads, links, photos and capture credits keep working and a legacy name can be
saved unchanged while editing bio or handle. Bios and Instagram handles are not
name-checked, only the handle format and link are validated.

Saves name the details they change. The form sends only what was edited, and the
route and `save_public_profile(p_username, p_bio, p_instagram, p_change_instagram,
p_change_username, p_change_bio)` leave everything else as it is in the database, so
a tab that is out of date cannot republish a removed handle, rename a profile back
or overwrite a newer bio; after a save the form takes the saved profile for the
details it did not edit and says so. Removing the handle sends the handle alone.
The function locks the owner's profile row before it reads the saved username, so
two overlapping saves of one account run one after the other and the "this name is
already yours" exception is judged against the latest name. The older two-argument
call (username and bio) still saves both and never changes a saved handle.

Apply `20261206100000_profile_instagram_and_name_policy.sql` and then
`20261206110000_profile_saves_and_name_normalization.sql` after the earlier profile
migrations. The first is unchanged from its first version; the second is safe to apply
to a database that has the first as originally written, to a clean install, and to a
local snapshot whose copy of the first was edited in place, and it can be applied
again. A change flag that is NULL is refused (`invalid_request`). To roll the app back, use the prior build and leave the
migration in place. The previous build's save call keeps working and keeps saved
handles; for a prohibited name it shows its generic "could not save" error, because
that build does not know the `inappropriate` result.

The Next.js image optimizer is limited to the static brand files in `/coastal`
(`images.localPatterns` in `next.config.ts`). Pages use plain `<img>`, and profile
photos are served only by `/api/profile/avatar/<username>` with `private, no-store`.
On the updated app, fresh requests for a photo through the optimizer are refused.
Copies that an earlier build, a proxy or a browser already cached are outside this
change and are not purged.

Limits: the list is a small high-confidence English/es-CR set, not a complete
filter; other languages and creative evasions are not covered, and no existing
username is scanned. The app has no profile report queue, moderator profile
reset, profile deletion or appeal path. Reporting covers media only. The Spanish
copy needs review by a native speaker.

To roll back the app, use the prior build and leave the migration in place
so any saved profiles and avatars are retained. The private avatar rows
belong to their canonical accounts and need no separate file cleanup.

## Homepage beach clips

Apply `20261204130000_landing_weekly_clips.sql` before running the new homepage.
Its public ranking returns up to one currently published clip per beach by
active Shakas received in the past 168 hours. Publication time and media ID
break ties. The app's beach activity map still has its separate 12-hour
highlight. To roll back the homepage, restore the previous app build and leave
the additive function and existing reactions in place.

The homepage and `/map` show a real Google map (Maps JavaScript API) of the five
MVP surf beaches, and only those: Tamarindo, Santa Teresa, Dominical, Uvita and
Pavones (public positions in `src/lib/beach-geography.ts`, OpenStreetMap
contributors; the Uvita point is the village, as no beach outline is mapped). The map is
a styled raster map in the Coastal palette. Its style (`src/lib/maps/surf-style.ts`) hides
points of interest, businesses, transit, roads and town and neighbourhood labels, and
the map is restricted to the Pacific coast. The beach buttons are ordinary page buttons
placed over the map from its own projection (`src/lib/maps/use-surf-map.ts`), so they keep
their accessible names, keyboard focus ring and Coastal colors, and they move apart when
two labels would overlap (`src/lib/maps/place-pins.ts`). If the map cannot load (no key,
a blocked script, a refused key, or no first draw within one 10 second deadline that covers the script, the
library and the first draw), the page says so, moves focus to the heading if a beach button had it, and shows the
plain beach list, which selects beaches and plays clips exactly like the map.

On the homepage the beach preview card floats over the Google map (a card on the right on a desktop, a sheet
along the bottom on a phone). The map fits the five beaches into the part the card leaves free
(`src/lib/maps/preview-inset.ts`, matching `landing.css`), centres a chosen beach there and moves Google's zoom
buttons to the top left so the card never hides them. A beach zoomed out of sight or under the card has no button:
focus only reaches what can be seen, and the map frame never scrolls (`overflow: clip`). Known limit: Google
draws its own controls and attribution in the language the page had when the map first loaded, so after
switching language they keep that language until the page is reloaded; the beach buttons and the map's name change at once.

The key is a browser key (`NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`). The server pages read it
from the process environment on each request and hand it to the page, so it only has to
be present when the app starts: no rebuild is needed to add or rotate it, and a
build with the key present also works. Never commit it. In Google Cloud, restrict it to
the **Maps JavaScript API** only and to **HTTP referrers**: the production site
(`https://beachhero.app/*` plus any `www` or staging host actually used) and, for a
demo, the exact local origins used such as `http://127.0.0.1:<port>/*`. The Cloud
project needs billing and the Maps JavaScript API enabled; neither can be checked from
this repository. An unrestricted key can be used by anyone who reads the page source.
The app sets no Content-Security-Policy today. If the host adds one, the map needs
`script-src` and `connect-src` `https://maps.googleapis.com`, `img-src`
`https://maps.gstatic.com https://*.googleapis.com https://*.ggpht.com`, inline styles and
`font-src` `https://fonts.gstatic.com`. Google draws its own logo and attribution; the page
adds only the OpenStreetMap credit for beach positions. Google receives the five public
beach positions and the area on screen; a visitor's reading for the nearby-beach button is never given to it.

The optional nearby-beach button asks the browser for one fresh position and
compares it to those public points in memory. BeachHero receives and stores no
visitor coordinates through that feature. A match centers and selects the beach
locally. The matching clip is requested only after an explicit Play or a separate
manual beach selection. The lookup does not check the visitor in and pending
lookups are discarded if the page is hidden or closed. Original media uploaded by photographers is
separate and can contain camera location metadata.

The homepage preview checks public visibility on every clip request, including
byte ranges. Like the main clip player, it currently buffers the object from
Storage before serving a range.
