# BeachHero developer and operator guide

Photographers sign in with an emailed code (or its button) and publish surf photos and short clips once, tagged with a beach and a date.
Anyone can browse a beach/date gallery, open a photo or play and seek a clip. The same BeachHero account can download published captures and publish new ones.
Signed-in viewers can report media, and moderators can hide it. Only the owner can change their own media, and the owner can always delete it, including after a moderator hid it.

## Scope (Linear TES-1 to TES-4)

| Issue | What it covers | Where |
| --- | --- | --- |
| TES-1 | Photographer signs in, uploads a photo (JPEG/PNG/WebP) or clip (MP4/WebM/MOV, at most 20 s and 150 MB) with a beach and date, and publishes it once | `/login`, `/settings`, `/upload`, `publish_media()` |
| HERO-2 | Coastal landing page with a surf hero, beach discovery map of the 59 placed beaches with search, and **Find my footage** into the gallery | `/` |
| TES-2 | Anonymous gallery by beach and date, detail page, clip playback with seeking (HTTP range) | `/`, `/gallery`, `/media/[id]`, `/api/media/[id]` |
| TES-3 | Report (signed-in, once per viewer), moderator hide with a reason, audit log, owner-only edit/delete | `/media/[id]`, `/mod`, `hide_media()`, `dismiss_report()` |
| Later MVP releases | Beach activity at all 59 beaches (Surfing and Behind a camera check-ins, Shaka highlights), Shakas, public profiles with pins and 30-day Capture activity, unhide and the operator's post-publish hide, English and Spanish (es-CR) | `/map`, `/u/[username]`, `/mod`, `scripts/moderate-media.mts` |
| TES-4 | End-to-end journey check | `npm run test:integration` and `npm run test:browser` in CI (see `apps/web/scripts/TESTING.md`, which also lists what is not ported) |

The landing hero uses the newest public photo. Its responsive editorial fallback is "Riding the rolling wave" by Austin Neill ([CC0 source](https://commons.wikimedia.org/wiki/File:Riding_the_rolling_wave_(Unsplash).jpg)). It is credited on the page and does not create a capture or appear in search.

## Architecture

One Ubuntu VPS runs everything: the Next.js app, plain PostgreSQL, Better Auth (sessions and email-link sign-in), the media
files on local disk, and the publication worker inside the app. There is no Supabase and no third-party auth, storage or API
gateway.

| Part | Where | Notes |
| --- | --- | --- |
| Privacy model | `db/migrations`, `db/tests` | RLS, column grants and SECURITY DEFINER functions, unchanged from the reviewed set. `00000000000000_platform_shim.sql` supplies the roles `anon`, `authenticated`, `service_role`, `auth.uid()/jwt()` and a `storage.objects` registry table that the policies read. |
| Data access | `apps/web/src/lib/db` | Each call is one transaction: the `bh_app` login runs `SET LOCAL ROLE anon|authenticated|beachhero_media_reader` with the caller's claims, so the policies decide. `bh_app` owns nothing, bypasses nothing and is never `service_role`. |
| Sign-in | `apps/web/src/lib/better-auth` | Better Auth with magic links plus an 8-character code per link (`sign-in-code*.ts`), in its own `better_auth` schema, through the `bh_better_auth_app` login. A password is the second way in (set in Settings). |
| Files | `apps/web/src/lib/storage` | One immutable file per object id under `BEACHHERO_MEDIA_ROOT` (`originals/`, `renditions/`, `quarantine/`, `tmp/`), mode 0600/0700. Bytes are written first, then registered in `storage.objects` under the uploader's policies; a row the database definitely refused removes the file at once; when the answer is lost (the commit may have gone through) the file stays, and the sweep removes it after the grace period only if no row accepted it. |
| Delivery | `apps/web/src/lib/db/media-delivery.ts`, `src/app/api/media/[id]` | Every request asks Postgres afresh. Published bytes come from the validated public rendition through the reader role, never the original. |
| Abuse limits | `db/migrations/20261209010000_*`, `src/lib/media/upload-slot.ts`, `src/lib/storage/disk-guard.ts` | Per account: at most 5 unpublished drafts, 450 MB of draft bytes and 3 GB of originals (row `beachhero_private.upload_limits`, tune with SQL), one upload at a time (cut off after a deadline that scales with size, or when slower than 100 KB/s after 30 s), 12 publish attempts an hour and a 30-minute cooldown for media that failed for good; three uploads at a time overall. An account that has never published may store one clip (150 MB) until its first publish. The upload route answers before reading a byte (statuses below); new uploads stop while less than 20% of the media filesystem is free (`BEACHHERO_MEDIA_RESERVE_PERCENT`). Drafts older than 7 days are deleted daily (`deploy/media/beachhero-draft-expiry.timer`). Published photos and clips are deleted about 30 days after publication (`db/migrations/20261210050000_published_media_expiry.sql`, `deploy/media/beachhero-media-expiry.timer`, mode `BEACHHERO_MEDIA_EXPIRY`, dry run by default, overdue alarm in every mode; see `deploy/media/README.md`). |
| Hide and delete | `src/lib/media/hide.ts`, `delete.ts` | Hide blocks every NEW request at once; a transfer already open may finish within the transfer deadline (at most 15 minutes). After deletion, copies may remain in backups for up to 30 days (pgBackRest keeps up to 4 fulls within 28 days; Hostinger keeps 2 daily and 2 weekly VPS backups). The public text is `/privacy` (`src/app/privacy`), which states that upper bound (`BACKUP_RETENTION_DAYS` in `src/lib/media/rules.ts`). |

Layout:

- `db/migrations`: ordered, forward-only SQL (run by the operator, never by the app). `db/provision-roles.sql` creates the three application logins afterwards (passwords from the environment, never the command line: `BEACHHERO_APP_PASSWORD`, `BEACHHERO_AUTH_PASSWORD`, `BEACHHERO_SWEEP_PASSWORD`). `deploy/postgres/pg_hba.conf.example` pins them to the one database. `db/tests`: transactional policy tests.
- `apps/web`: the app. `apps/web/scripts`: tests and operator tools.

## Local development and tests

Needs Node 22 or 24, Docker (disposable `postgres:17` on loopback, data in RAM), `psql`, `ffmpeg`/`ffprobe`.

```sh
cd apps/web && npm ci
npm run typecheck && npm run lint
npm test                 # unit tests
npm run test:db          # all SQL policy suites on a disposable PostgreSQL
npm run build && npm run test:integration   # real app, real policies, real files
```

`scripts/lib/stack.mts` starts the disposable stack (PostgreSQL, migrations, both logins, a private media root, Better Auth tables)
and `startApp` runs the production build against it. Use synthetic data only.

## Configuration (server environment, never in the browser or the repository)

| Variable | Purpose |
| --- | --- |
| `BEACHHERO_DEPLOYMENT` | `hosted` on the VPS, `local` otherwise |
| `APP_ORIGIN` | Public origin, bare `https://` in hosted mode |
| `BEACHHERO_DB_URL` | `postgresql://bh_app:...@127.0.0.1:5432/beachhero` (loopback; any remote host must present a verifiable certificate) |
| `BEACHHERO_AUTH_DB_URL` | Same database as `bh_better_auth_app` |
| `BEACHHERO_ADMIN_DB_URL` | Operator only, for `npm run migrate` (never in the app's environment, never on a command line): the database owner over the local socket |
| `BEACHHERO_SWEEP_DB_URL` | The `bh_sweep` login for the operator timers (orphan sweep, draft expiry): it may call only `media_object_registered`, the `expire_draft_*` / `stale_drafts` functions and the `expire_media_*` / `due_published_media` / `expiry_overview` functions; it is NOT a read-only login |
| `BEACHHERO_MEDIA_ROOT` | Absolute path, owned by the app user, e.g. `/var/lib/beachhero/media` |
| `BEACHHERO_AUTH_CLIENT_DAY_LIMIT` | Optional: sign-in emails one client address may request per day (default 30, 1 to 100000: shared mobile-carrier addresses carry many people; the browser test stack raises it) |
| `BEACHHERO_AUTH_GLOBAL_DAY_LIMIT` | Optional: sign-in emails the whole site sends per day (default 1000, 10 to 100000). Match it to the mail provider's daily send allowance. The hourly limit follows (a fifth of it, at least 40). One mailbox receives at most 12 sign-in emails a day, from anyone, and at most 6 fresh requests in 15 minutes (a resend from a browser that already holds a live code for that address uses a separate 3 per 15 minutes, still within the 12 a day). Someone who knows an address can use up its 12 for the day and keep the person from getting a code until the next day; a password, if set, still works. Accepted for launch, watch the first week |
| `BEACHHERO_REQUEST_TIMEOUT_SECONDS` | Optional, read by `scripts/http-timeouts.cjs`: how long Node lets one request take to arrive (default 1920, 60 to 7200) |
| `BEACHHERO_MEDIA_RESERVE_PERCENT`, `BEACHHERO_UPLOAD_SLOTS` | Optional: share of the media filesystem kept free (default 20, 5-90) and uploads at a time overall (default 3, 1-8) |
| `BETTER_AUTH_SECRET`, `BEACHHERO_INGRESS_KEY` | Random secrets (the ingress key is 32 random bytes in hex, shared with the reverse proxy) |
| `BEACHHERO_MAIL_MODE=smtp`, `BEACHHERO_SMTP_HOST/PORT/USER/PASS`, `BEACHHERO_MAIL_FROM` | Sign-in email |
| `BEACHHERO_SMTP_CA_FILE` | Optional: PEM file with the CA that signed the SMTP server's certificate |
| `BEACHHERO_MAIL_ALLOWED_RECIPIENTS` | Comma-separated exact addresses; while it is set only these addresses receive email (a staging allow-list). Public sign-up leaves it unset |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Optional browser key for the beach map, read at request time (restrict it by HTTP referrer in Google Cloud); without it the map shows the fallback |

## Operator tools (run on the VPS as the database owner)

```sh
npm run delete-account -- <account-uuid>   # needs BEACHHERO_OPERATOR_DB_URL and BEACHHERO_MEDIA_ROOT; on the VPS use the runbook wrapper delete-account.sh <uuid> (maintenance lock, refused during a restore)
BEACHHERO_ADMIN_DB_URL=... npm run migrate            # applies db/migrations in order; --status lists them (npm run migrate -- --status)
npm run auth-schema                                    # creates the sign-in tables in the better_auth schema; run once after the migrations and the logins, safe to repeat (BEACHHERO_AUTH_DB_URL, APP_ORIGIN, BETTER_AUTH_SECRET)
npm run sweep-media -- --apply                         # removes files no registry row names (older than one hour); BEACHHERO_SWEEP_DB_URL
npm run expire-drafts -- --apply                       # deletes drafts older than 7 days (BEACHHERO_SWEEP_DB_URL)
BEACHHERO_MEDIA_EXPIRY=dry-run npm run expire-media     # lists published items past their expiry date; deletes only with BEACHHERO_MEDIA_EXPIRY=apply and --apply (tripwire: --accept-due=<count>)
```

### Order for a new database

1. `npm run migrate` (the database owner, `BEACHHERO_ADMIN_DB_URL`): schemas, policies and functions.
2. `db/provision-roles.sql` (passwords in the environment): the three logins and an empty `better_auth` schema owned by `bh_better_auth_app`.
3. `npm run auth-schema` (the app's environment: `BEACHHERO_AUTH_DB_URL` as `bh_better_auth_app`, `APP_ORIGIN`, `BETTER_AUTH_SECRET`): Better Auth's tables and BeachHero's three helper tables. Without this step no one can sign in. It sends no mail and needs no SMTP, media or ingress settings. `scripts/auth-schema.integration.mts` provisions a database exactly this way and sends a sign-in email (button and code) through it. The script also creates `sign_in_code`: **rerun `npm run auth-schema` on deploy**, it is idempotent and needs no SQL migration.

### Post-publish moderation and Capture activity (`20261217000000`, `20261218000000`)

- `20261217000000_automated_moderation_hide_unhide.sql` (HERO-33): adds the audit action `unhide_media`, gives
  owners the hide reason of their own hidden captures (`own_media`), the moderator unhide on `/mod` ("Recently
  hidden"), and operator functions in `beachhero_private` that no application login, reader or sweeper can call.
  An unhide moves the files back first, then clears the hide in one transaction; the 30-day expiry date is never
  changed and closed reports are not reopened.
- `20261218000000_profile_capture_activity.sql` (HERO-34 and HERO-33): the 30-day Capture activity on public
  profiles counts and lists photos and clips alike (pins stay clips only; same columns and JSON keys, so the
  previous app reads it), and creates `beachhero_operator_moderator`, a NOLOGIN role with schema usage on
  `beachhero_private` and EXECUTE on the seven `operator_*` functions only (no table privileges, no row-security
  bypass). An operator login is made a member of it outside the migrations; `db/provision-roles.sql` is unchanged.
- `scripts/moderate-media.mts` (operator only, on the server that holds the database and the media root; the app
  never runs it). Settings come from the environment only: `BEACHHERO_OPERATOR_DB_URL` (local socket or loopback,
  never printed), `BEACHHERO_MEDIA_ROOT`, `BEACHHERO_DEPLOYMENT`. It hides, never deletes, and refuses during a
  restore and for a database on another machine. A hide is refused for an item a moderator already unhid unless
  `--override-unhide` is given. Exit 0 ok, 1 refused or failed, 2 bad usage; `--json` prints one JSON object.

```sh
npm run -s moderate-media -- list-published [--limit 200] [--after <cursor>] [--json]
npm run -s moderate-media -- hide --id <uuid> [--reason "..."] [--override-unhide] [--json]
npm run -s moderate-media -- unhide --id <uuid> [--reason "..."] [--json]
```

- Rollback: both migrations are forward-only and an app-only rollback keeps working on them. To remove the role
  again without touching data: `drop owned by beachhero_operator_moderator; drop role beachhero_operator_moderator;`
  (after revoking any operator login's membership).

### Upload route answers (`PUT /api/upload/<id>`)

| Status | Meaning | What the page tells the person |
| --- | --- | --- |
| 204 | stored | continues to publish |
| 401 / 403 / 404 | no session, wrong origin or ingress, not their draft | sign in again |
| 409 | the draft already has its file | continues to publish (a retry) |
| 413 | over 150 MB (clip) or 50 MB (photo) | file too large |
| 507 | a limit or the disk: the account's drafts or total storage, or the server's free space; with header `x-beachhero-reason: first-capture` the account has not published yet and its earlier unfinished capture still counts | storage message; for `first-capture`: publish or delete the unfinished capture in My uploads |
| 429 | another upload is running for this account, this draft, or every upload slot is taken | busy, try in a minute |
| 408 | the body stalled, or averaged under 100 KB/s after 30 s, or passed the deadline `min(30 min, 60 s + size / 100 KB/s)` (the slot is released at once) | connection too slow: use Wi-Fi; a clip needs about 1 Mbps |
| 503 | no database connection could be had for the upload (the small lease pool or the database) | server busy, try in a minute |
| 502 | storage or database error while storing | upload failed, check your connection |

Minimum uplink: the app promises 100 KB/s (about 1 Mbps), so a 150 MB clip can take up to 26 minutes. Node itself cuts a request after 300 s unless told otherwise, so the app server runs with `--require apps/web/scripts/http-timeouts.cjs` (it raises `requestTimeout` to 32 minutes, `BEACHHERO_REQUEST_TIMEOUT_SECONDS`); the systemd unit sets `NODE_OPTIONS=--require=/opt/beachhero/current/apps/web/scripts/http-timeouts.cjs`. The reverse proxy must allow the same time (see the runbook: `proxy_request_buffering off`, `proxy_read_timeout` and `client_body_timeout` for the upload location).

Deploying, DNS, HTTPS ingress, backups and the restore drill belong to the VPS runbook, not this file.

## Google map of the surf beaches

The homepage and `/map` show a real Google map (Maps JavaScript API) of 59 placed surf beaches: the six featured
beaches in `BEACH_PLACES` (Tamarindo, Santa Teresa, Dominical, Playa Hermosa - Osa Peninsula, Playa Chaman and
Pavones; public positions in `src/lib/beach-geography.ts`, OpenStreetMap contributors) plus 53 more catalogue surf
spots (below). Playa Chaman keeps the id `uvita` and its point is the surf beach SINAC's
Marino Ballena map calls "Playa Colonia o Chamán", on the OpenStreetMap coastline; OSM's
"Playa Colonia" outline also covers the Playa Uvita shore, so it is not used. Playa Hermosa - Osa Peninsula is a
catalogue row pinned at its catalogue point (20261216000000 below). The map is
a styled raster map in the Coastal palette. Its style (`src/lib/maps/surf-style.ts`) hides
points of interest, businesses, transit, roads and town and neighbourhood labels, and
the map is restricted to the Pacific coast. The beach buttons are ordinary page buttons
placed over the map from its own projection (`src/lib/maps/use-surf-map.ts`), so they keep
their accessible names, keyboard focus ring and Coastal colors, and they move apart when
two labels would overlap (`src/lib/maps/place-pins.ts`). If the map cannot load (no key,
a blocked script, a refused key, or no first draw within one 10 second deadline that covers the script, the
library and the first draw), the page says so, moves focus to the heading if a beach button had it, and shows the
plain beach list, which selects beaches and plays clips exactly like the map.

The homepage map also marks the other surf spots on Costa Rica's Pacific coast, and each of them is a BeachHero
beach: photos and clips can be published there, its gallery browsed by date, and its weekly Shaka-ranked clip
played from the map. This is the first coverage area: of the 62 spots on the list Adrian supplied, 54 are in the
catalogue, 5 are the pilot beaches and 3 stay unplaced (Caldera Jetty, Quepos Bombie, Drake's Bay: no beach, no marker,
no picker entry), so it is not every surf spot. One drawn spot, Punta Burica, is just across the border in
Panama; its card and list entry say Panama, never Costa Rica. Positions come from the catalogue
`apps/web/src/data/surf-spots/cr-pacific.json` (OpenStreetMap data under the ODbL, a few points from GeoNames
under CC BY 4.0; every name and point is backed by open or official geographic sources, and each spot says
whether it marks the feature, the beach as a whole or an approximate place; sources, rules, the unresolved list
and the rebuild steps are in that folder's README). It is bundled with the page; beaches that already have a pin
are linked there and never repeated, so Playa Hermosa - Osa Peninsula is a featured pin and the other 53 catalogue
spots are dots: 6 + 53 = 59 placed beaches. From the coast zoom on, spots are small hollow dots under the featured beach
labels, merged into a count where they crowd (a count zooms in). A tap opens a card with the name, canton and
province (district, province and Panama for Punta Burica), its weekly clip or "No clip with Shakas this week",
Play (the clip loads only then), Open clip and "Find footage here", how precise the marker is and the source.
The dots are not in the Tab order: the List view names all 59 beaches once (the six featured beaches, then the
53 spots north to south), which is the keyboard path. Showing them sends nothing anywhere.

### Catalogue beaches (`20261215000000_catalogue_beaches.sql`)

- The migration adds the 54 spots to `public.beaches` under the catalogue `id` and `name` (insert only missing
  rows) and adds `check_in_enabled`, true for the five pilot beaches only. The five rows keep their ids and names.
  No coordinates are stored. Running it again changes nothing; `db/tests/catalogue_beaches.sql` replays it.
- Check-ins follow that column: `beach_activity()` returns only beaches with `check_in_enabled`, and the check-in
  write refuses any other beach ("Choose a listed beach and activity"). This migration enabled the five only;
  20261216000000 added Playa Hermosa - Osa Peninsula and 20261219000000 (below) the rest. Switching check-ins on
  for more beaches is an update of that column, not a new function.
- Every picker (upload, correcting a failed upload, gallery search) lists the 59 in one alphabetical order,
  the same in English and Spanish (`sortBeaches` in `src/lib/beaches.ts`).
- `scripts/catalogue-beaches.test.mts` fails if the catalogue and the migration drift apart. Ids are frozen once
  a clip can point at them; a rename is a new migration that changes `name` only.
- If only the app is reverted (the previous release on a migrated database), nothing changes for the five, but
  the 54 rows stay and the previous app reads them: its upload and gallery pickers list all 59 (an upload at a
  spot still publishes, and its gallery works), and `/map` lists 59 beaches, where a spot shows "Counts
  unavailable", opens with "Could not load recent check-ins." and a check-in there is refused with "That did not
  save. Your count has not changed." (the existing check-in stays). Its home map does not read these rows and
  keeps calling the spots "No BeachHero clips here yet." Captures published at a spot stay valid and public
  under the same rules. There is no down script: removing the rows would orphan those captures. Checked by
  running the previous release's build against a migrated test database.
- If the app is newer than the database (the migration not yet applied), the home map shows the 54 spots as
  reference only (the earlier neutral card, no Play or footage link) and the pickers list the five
  (`scripts/catalogue-upgrade.browser.mts`, which then applies the migration under the running app).

### Playa Hermosa - Osa Peninsula check-ins (`20261216000000_playa_hermosa_osa_check_in.sql`)

- Data only: sets `check_in_enabled` on the existing catalogue row `playa-hermosa-osa-peninsula-r14207463`,
  only while it is off. Id, name, captures and links stay as they were; running it again changes nothing.
- The app pins it at its catalogue point (`BEACH_PLACES`, manual check-in, no outline) and lists it on `/map`
  and the home map between Dominical and Playa Chaman (`LANDING_BEACH_IDS`); the home list and search show it
  once, as a featured beach. On a database without its row the home map keeps it as a reference spot.
- Rollback: revert the app, then
  `update public.beaches set check_in_enabled = false where id = 'playa-hermosa-osa-peninsula-r14207463';`.
  Existing check-ins there are kept (they drop out of the guest totals and new ones are refused), and its
  captures and gallery are untouched.

### Check-ins at all 59 beaches (`20261219000000_all_beaches_check_in.sql`)

- Data only: sets `check_in_enabled` on every `public.beaches` row where it is still off, so `beach_activity()`
  returns all 59 placed beaches and the check-in write takes any of them. Ids, names, captures and links stay as
  they were; running it again changes nothing. The file names no beach and stores no coordinates
  (`scripts/catalogue-beaches.test.mts` checks its text). Caldera Jetty, Quepos Bombie and Drake's Bay have no
  row, so they stay without check-ins.
- `/map` (Beach activity) shows the 59 (`src/app/map/beach-explorer.tsx`): one clustered map that fits them all
  (crowded beaches merge into a count; a count zooms in, and at the closest zoom opens a list of its beaches with
  a close button), a Map/List switch, and a list in the home order (the six placed beaches, then the spots north
  to south) with an accent-insensitive search by name, area or province. A beach chosen in the List opens the
  map on it. Every quick view shows the place, counts, the Shaka highlight, "Find footage here", how precise the
  marker is with its source, and the check-in panel. `?beach=` stays the only selection; an unknown id (also the
  unplaced Caldera Jetty) opens Pavones. The location suggestion still only knows the five outlined beaches.
- Release order: apply 20261219 before the new app serves. On a database without it the new app lists all 59,
  but the spots show "Counts unavailable" and a check-in there is refused; the six work as before.
- Rollback: revert the app, then
  `update public.beaches set check_in_enabled = false where id not in ('dominical','uvita','pavones','santa-teresa','tamarindo','playa-hermosa-osa-peninsula-r14207463');`.
  Existing check-ins at the spots are kept (they drop out of the guest totals and new ones are refused), and
  their captures and galleries are untouched.

On the homepage the beach preview card floats over the Google map (a card on the right on a desktop, a sheet
along the bottom on a phone). The map fits the six featured beaches into the part the card leaves free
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
adds only the OpenStreetMap credit for beach and surf beach positions (with the ODbL link). Google receives the
public beach positions and the area on screen (the surf beach dots are drawn by the page); a visitor's reading for the nearby-beach button is never given to it.
