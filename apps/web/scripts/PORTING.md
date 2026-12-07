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
| `*.browser.mts` (guest-gallery, photographer-signup, beach-map, language-switch, landing-weekly, public-rendition, public-profiles) | Playwright. Replace the launcher env (`APP_URL`, inbox, Supabase keys) with `startStack` + `startApp` + `scripts/lib/synthetic-smtp.mts`; sign in with `stack.signIn(...).cookie` where email delivery is not the subject. Link-existing/native-link steps are gone with the feature. |
| `lib/published-rendition-fixture.mts`, `verified-clip-fixture.mts`, `weekly-clip-fixture.mts`, `better-auth-session-fixture.mts`, `email-auth.mts`, `browser-email-auth.mts`, `check-media-isolation.mts` | Fixtures for the above; superseded by `stack.mts` and `prepareStoredMedia`. |
