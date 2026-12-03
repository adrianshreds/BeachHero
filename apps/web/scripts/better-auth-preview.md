# HERO-1 Better Auth lifecycle preview

Use Node 22, the Supabase CLI, Docker, psql and Chromium. Copy the checked-in config, migrations and seed into a new disposable Supabase working directory. Give it its own project ID and unused API, database, inbox and SMTP ports. Set the native Auth Site URL to the app origin and add its exact `/auth/link-existing/callback` URL to `additional_redirect_urls`. Enable the local SMTP port and keep the email rate limits suitable for synthetic tests.

```sh
docker network create --driver bridge --ipv6=false \
  --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 bh-better-auth-lifecycle-loopback
supabase --workdir "$preview_stack" start --network-id bh-better-auth-lifecycle-loopback
```

The app uses 38463 and its standalone token bridge uses 38464. Supabase uses 64721 (API), 64722 (DB), 64724 (Mailpit web) and 64725 (SMTP). Verify published listeners are bound to loopback and that IPv6 is off. Apply the migrations before setup. Keep the CLI output and generated environment outside the repo in a directory with mode 0700 and files with mode 0600.

```sh
cd apps/web
npm ci
umask 077
# Load the disposable stack's public and DB values without printing them.
# Required for setup: APP_ORIGIN, BEACHHERO_OIDC_ISSUER (same origin here),
# NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
# SUPABASE_DB_URL, BEACHHERO_TEST_SMTP_PORT and BEACHHERO_TOKEN_BRIDGE_ORIGIN.
node node_modules/tsx/dist/cli.mjs scripts/setup-better-auth-preview.mts "$private_dir/preview.env"
```

Build with the two `NEXT_PUBLIC_SUPABASE_*` values only. Start Next on `127.0.0.1:38463` with the environment produced by setup and no service-role or native signing key. In a separate process run `node node_modules/tsx/dist/cli.mjs scripts/local-token-bridge.mts`. Give only that process the disposable native signing key (`BEACHHERO_LOCAL_JWT_SECRET` from the stack's `JWT_SECRET`), `BEACHHERO_OIDC_ISSUER`, `BEACHHERO_TOKEN_BRIDGE_ORIGIN`, `BEACHHERO_TOKEN_BRIDGE_KEY` and `BEACHHERO_READER_CLIENT_ID`. The bridge is a local script and must be excluded from deployment packaging.

Open [the local app](http://127.0.0.1:38463/) and [Mailpit](http://127.0.0.1:64724/). Use a unique `@example.test` mailbox and open emailed links in the browser that requested them. Existing synthetic native photographers can check **Link my existing BeachHero account**, redeem the Better Auth link and then request and redeem the separate native PKCE link. The native provider must verify the destination user ID. Merely sharing an email address grants no access. An existing conflicting mapping is kept and requires deliberate resolution. The mapping uses a fixed identity realm independent of the site's web origin. OIDC discovery uses its separately configured issuer URL. Settings requires its own one-use email proof to enable or replace a password.

Database-backed fixed windows admit six mail requests per mailbox per 15 minutes across sign-in, Settings and account linking, with global maxima of 40 per hour and 90 per day. Password attempts have a separate six-per-15-minute mailbox limit and global maxima of 150 per hour and 500 per day. Limits count attempts before invoking the SDK. Suppressed email requests receive the same notice, and failed password attempts receive the same error. Recipient buckets use keyed hashes. Expired buckets are removed during use. A filled global budget pauses delivery for every mailbox in that window.

## Tests and deletion

In a separate test terminal use the private preview environment, plus `APP_URL`, `MAILPIT_URL`, `SUPABASE_DB_URL` and the disposable `SUPABASE_SERVICE_ROLE_KEY`. Run `npm run test:browser` and `npm run test:integration`. The integration suite uses a separate native reader created by `scripts/create-media-reader-fixture.mts` whose output belongs only in the test terminal. Run `supabase/tests/scaled_back_mvp.sql` against the disposable database. Some tests retain synthetic media for the preview. Run browser tests on a fresh stack or wait for the mail budgets to roll over if repeated runs reach the cap.

Only run the operator deletion command against a synthetic preview account and supply its canonical UUID. Deletion first revokes sessions, closes the upload gate and marks the media. The operator removes bytes through the Storage API and finishes marked media rows. It then removes the native user through Auth Admin. The final SQL transaction removes the Better Auth user, linked identities and profile and records the UUID tombstone. A retry after any failed step continues the same deletion. Immutable audit references remain. A deleting account can no longer use the app, obtain authenticated Data API access, or refresh native sessions.

## Hosted boundary

OIDC discovery, asymmetric photographer and reader credentials, user permissions, Storage policies and guest streaming run locally. Supabase CLI lacks Custom OIDC registration. The standalone bridge verifies the application's original tokens again and translates them for the disposable legacy gateway. Neither the local signer nor its signing key belongs in the Next build. The hosted path is gated and only designed to pass the original asymmetric credentials. The first hosted check requires an approved HTTPS issuer registered with Custom OIDC in a disposable hosted project. Verify original photographer and reader tokens through both the Data API and Storage. Independent hosted work still includes real email delivery, native issuer retirement, legacy email changes and conflicts, and validation of provider-internal session revocation on the target version. Interactive OIDC login is outside the implemented flow.
