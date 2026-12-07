# How the suites run

Every suite runs on a disposable plain-PostgreSQL stack (Docker, one container per run, removed at the end), local files
for media and the real application. Synthetic data only. Nothing here touches a real database or sends real email.

| What | Command | Notes |
| --- | --- | --- |
| Unit tests | `npm test` | No stack. |
| SQL policies | `npm run test:db` | |
| End-to-end (database, files, app routes) | `npm run test:integration` | `scripts/hostinger.integration.mts` is the model for a new suite: `startStack`, `startApp`, `stack.signIn`, `stack.db.*`, `stack.store`, `stack.operator` from `scripts/lib/stack.mts`. |
| Browser (Playwright, 13 suites) | `npm run build && npm run test:browser` | `scripts/lib/browser-stack.mts` starts the stack, the app with a synthetic Maps key and a test-only fault preload (`db-fault.mjs`), and a local SMTP inbox (`plain-inbox.mts`). Google is always the stand-in in `fake-google-maps.mts`. |
| New-server sign-in | `scripts/auth-schema.integration.mts` (part of `test:integration`) | Provisions a database the production way (`provision-roles.sql` only, no sign-in tables), shows sign-in fails, runs `npm run auth-schema` as the operator does, then sends a sign-in email through it and checks the session keeps no IP address. |
| Sign-in code (pure) | `scripts/sign-in-code.test.mts` (part of `test`) | Alphabet (31 symbols, no look-alikes), tidy-up of typed codes, keyed hashes bound to row and purpose, sealed token (tamper, purpose, lifetime), the code cookie and the resend pause. |
| Sign-in code (database) | `scripts/sign-in-code.integration.mts` (part of `test:integration`) | The real configuration and a local inbox: issuing, 50 parallel guesses stay at five tries, single use under 20 parallel submissions, replacement on resend, purpose binding, expiry and purge, a failed send removes the row (or gives back the earlier live code, so the email already received keeps working, with wrong tries made during the failed send still counted), the resend and password allowances, and the reviewer's rotating-client resend loop held to 12 a day. |
| Sign-in code (browser) | `scripts/sign-in-code.browser.mts` (part of `test:browser`) | Cross-device (button refused elsewhere without spending the code, code typed where asked), wrong codes and the five-miss end, reload then resend from the sealed address, live regions (countdown not announced each second, repeated errors announced), keyboard focus on resend, different email, Settings confirmation and save errors, identical page and cookie for known, unknown and being-deleted addresses, purpose confusion and session switch in a second tab, old 8-character passwords, a right password with no active BeachHero account leaves no session or cookie, the same when the account check and the session delete both fail (the cookie never leaves), the button's browser binding unchanged by a resend, identical resend response headers after a reload with and without a live code, resend after a lost first email, forgot password (also across a reload and a resend), Spanish. |
| Header rows (browser) | `scripts/header-layout.browser.mts` (part of `test:browser`) | Guest, member and moderator headers on the landing, the sign-in page, the map and Settings, each opened in English and in Spanish and resized from 320 px to 1480 px in 4 px steps (plus 375, 390, 990, 1000, 1024, 1920 and 2560): both languages give the same layout, rows, header height and, in the narrow grid, columns, with no link cropped, outside the header or wider than the page. Also the same with a classic scrollbar. At twice the text size (root 32 px), 320 to 1480 px in 8 px steps: no label, logo or language button overlaps another, is cut off or leaves the page, the layout and grid columns still match between the languages, and at 320 and 390 px Tab reaches the logo, both language buttons and every link, each fully in view with its focus outline. A label that outgrows its width threshold in globals.css or landing.css fails here. |
| Emailed button recovery (browser) | `scripts/link-recovery.browser.mts` (part of `test:browser`) | The button pressed from a stand-in mail page on another site (localhost): in the browser that asked it signs in, in the same tab and in a new tab; a link scanner (no cookies) and another browser are sent to the sign-in page with no email sent, no code used and no session, and the page says why and offers both ways on (go back and type the code there, or get a new code here), with focus on the message and the address field next; a fresh code asked there works there, the message does not come back on reload, and the first browser's code still works; pressed late in the browser that asked (the binding lasts a day, the code 5 minutes) it is told the code expired, with the destination kept; the same page in es-CR. With a code waiting in both browsers, A's button in B is refused and B's page (its own code step) says to type that code or choose “Use a different email”, keeping the message and `error=browser` through a reload and back on the address form (where it points at the form); nothing is sent, used or dropped until B starts over (only B's code goes); a fresh request clears the message, its code works in B and A's original code still works in A; the waiting-browser text in es-CR. |
| Upload timeout preload | `scripts/http-timeouts.test.mts` (unit) and the last test of `abuse-limits.integration.mts` | The app process is started with `scripts/http-timeouts.cjs`, as the unit does with `NODE_OPTIONS`. |
| Legacy media backfill | `node --experimental-strip-types scripts/legacy-backfill.integration.mts` | Covers `scripts/backfill-public-media.mts`. |

The app refuses uploads when less than a reserve of the media filesystem is free (production default 20%, `BEACHHERO_MEDIA_RESERVE_PERCENT`). `startApp` gives the app the smallest reserve (5%) so the result never depends on how full the machine is; `BEACHHERO_TEST_RESERVE_PERCENT=90` with `TMPDIR` on a fuller disk reproduces the 507 a nearly full runner caused.

`node scripts/require-all-tests.mts <script>` runs one npm script and fails if any test was skipped. Use it for every
script above except `test:db`.

## Legacy media backfill (`scripts/backfill-public-media.mts`)

Only needed if rows are imported from the old hosted database. It builds the sanitized public copy of each published
photo and clip that has none (dry run unless `--apply`; `--check-coverage` audits the whole catalog and exits 1 while
anything is outstanding). It needs a login `bh_legacy_backfill` in the role `beachhero_legacy_backfill` with connect on
the `beachhero` database; `db/provision-roles.sql` does not create it, so an operator creates it for the run and drops
it afterwards. Settings are listed at the top of the script.

## What is not ported

The Supabase-only tests went with the features they covered: the link-existing / native-Supabase sign-in flow, the
conflicting-native-account case and the reader OIDC token discovery (the media reader is now a database role,
`stack.db.reader()`, covered by `read-side-delivery.integration.mts`).
