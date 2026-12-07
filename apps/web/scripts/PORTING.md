# Suites still to port from the Supabase-era harness

These files still talk to supabase-js, the Supabase CLI launcher or the JWT/OIDC bridge, so they are NOT in `package.json`
and do not run. They keep their assertions for porting; delete each file once its replacement passes.

Port them onto `scripts/lib/stack.mts` (`startStack`, `startApp`, `stack.signIn`, `stack.db.*`, `stack.store`,
`stack.operator`). `scripts/hostinger.integration.mts` is the model. Pattern for an old `client.from(t)` call:
`stack.db.account(id).query("select ... where ...", [params])`; for `rpc`, `stack.db.account(id).rpc(fn, args)`;
for Storage uploads, `PUT /api/upload/:id` on the app (or `putAndRegister` from `src/lib/db/objects.ts`);
for Storage reads, `/api/media/:id` or `store.readAll` after a registry lookup.

| Suite | Notes |
| --- | --- |
| `mvp.integration.mts` | Lifecycle, reports, moderation, hide/delete, account deletion. Largest. Replace `admin.auth.admin.*`/service role with `stack.operator`. |
| `beach-activity.integration.mts`, `public-profiles.integration.mts`, `read-side-delivery.integration.mts` | Same pattern. read-side-delivery's reader login becomes the `reader` actor (`stack.db.reader()`). |
| `legacy-backfill.integration.mts`, `backfill-public-media.mts` | Needs the `beachhero_legacy_backfill` role and `prepareStoredMedia(..., legacyOnly=true)`. Only relevant when legacy rows are imported. |
| `lib/published-rendition-fixture.mts`, `verified-clip-fixture.mts`, `better-auth-session-fixture.mts`, `email-auth.mts` | Only `mvp.integration.mts` still uses these; delete them when it is ported (use `stack.signIn` and `prepareStoredMedia`). |

## Browser suites (ported)

All seven Playwright suites (`guest-gallery`, `photographer-signup`, `beach-map`, `language-switch`, `landing-weekly`,
`public-rendition`, `public-profiles`) run against a disposable plain-PostgreSQL stack, the built app and local files:
`npm run build && npm run test:browser` (or `node scripts/require-all-tests.mts test:browser`, which also fails on any skip).
`scripts/lib/browser-stack.mts` starts the stack (`startBrowserStack`), the app with a synthetic Maps key and a fault preload
(`db-fault.mjs`), and a local SMTP inbox (`plain-inbox.mts`, replacing Mailpit). Google is always the stand-in in
`fake-google-maps.mts`. The native Supabase link-existing and reader-token tests went with those features.
