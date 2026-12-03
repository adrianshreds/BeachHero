# HERO-1 Better Auth lifecycle preview

Use Node 22, the Supabase CLI, Docker, psql and Chromium. Copy the checked-in config, migrations and seed into a new disposable Supabase working directory. Give it its own project ID and unused API, database, inbox and SMTP ports. Set the native Auth Site URL to the app origin and add its exact `/auth/link-existing/callback` URL to `additional_redirect_urls`. Enable the local SMTP port and keep the email rate limits suitable for synthetic tests.

```sh
docker network create --driver bridge --ipv6=false \
  --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 bh-better-auth-recheck-loopback
supabase --workdir "$preview_stack" start --network-id bh-better-auth-recheck-loopback
```

The app uses 38465 and its standalone token bridge uses 38466. Supabase uses 64821 (API), 64822 (DB), 64824 (Mailpit web) and 64825 (SMTP). Verify published listeners are bound to loopback and that IPv6 is off. For a fresh fixture database, stop and recreate only this disposable project on the same custom network. The CLI database reset recreated the DB container on its default network with public bindings. Apply the migrations before setup. Keep the CLI output and generated environment outside the repo in a directory with mode 0700 and files with mode 0600.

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

For an already bootstrapped preview, the Better Auth schema owner must also grant the migration owner column-level SELECT on `better_auth."user"."emailVerified"` before starting this version. Fresh setup grants it automatically.

Build with the two `NEXT_PUBLIC_SUPABASE_*` values only. Start Next on `127.0.0.1:38465` with the environment produced by setup and no service-role or native signing key. In a separate process run `node node_modules/tsx/dist/cli.mjs scripts/local-token-bridge.mts`. Give only that process the disposable native signing key (`BEACHHERO_LOCAL_JWT_SECRET` from the stack's `JWT_SECRET`), `BEACHHERO_OIDC_ISSUER`, `BEACHHERO_TOKEN_BRIDGE_ORIGIN`, `BEACHHERO_TOKEN_BRIDGE_KEY` and `BEACHHERO_READER_CLIENT_ID`. The bridge is a local script and must be excluded from deployment packaging.

Open [the local app](http://127.0.0.1:38465/) and [Mailpit](http://127.0.0.1:64824/). Use a unique `@example.test` mailbox and open emailed links in the browser that requested them. Existing synthetic native photographers can use the default sign-in form. After verifying the Better Auth link, a confirmed native mailbox prompts the photographer to request and redeem a separate native PKCE link. BeachHero uses the native session's verified ID, closes that temporary session and checks that the mailbox still identifies exactly one native account before saving the mapping. Signup allocates a UUID only when the verified mailbox has no confirmed native candidate. Returning photographers with an established mapping can continue after one link. The mapping uses a fixed identity realm independent of the site's web origin. OIDC discovery uses its separately configured issuer URL. Settings requires its own one-use email proof to enable or replace a password.

A conflict between two existing accounts, or more than one confirmed native account for a mailbox, stops sign-in and preserves the existing mappings. Recovery requires separate approval and verified ownership of both accounts, followed by an explicit decision about the data under each UUID. This preview has no reassignment or merge tool. If a temporary native session cannot be revoked after retry, the callback fails before creating a mapping. A hosted rollout must keep native ownership proof available for eligible photographers and define the cutover for parallel native signup and later issuer retirement.

Database-backed fixed windows admit 24 mail requests and 30 password attempts per client every 15 minutes. All local requests share the allowance of the direct loopback listener. The client allowance is charged first, even if a later limit refuses the attempt. Mail has a six-per-mailbox limit every 15 minutes across sign-in, Settings and account linking, plus global limits of 40 per hour and 90 per day. Passwords have a separate six-per-mailbox limit every 15 minutes and global limits of 150 per hour and 500 per day. Suppressed email requests receive the same notice, and failed password attempts receive the same error. Bucket identifiers use keyed hashes.

Hosted operation needs a trusted proxy that strips incoming client-address headers, derives a normalized address from a verified peer and forwards it through a protected ingress. Block direct access to the app server and validate proxy topology before using network addresses for client allowances.

## Tests and deletion

In a separate test terminal use the private preview environment, plus `APP_URL`, `MAILPIT_URL`, `SUPABASE_DB_URL` and the disposable `SUPABASE_SERVICE_ROLE_KEY`. Run `npm run test:browser` and `npm run test:integration`. The integration suite uses a separate native reader created by `scripts/create-media-reader-fixture.mts` whose output belongs only in the test terminal. Run `supabase/tests/scaled_back_mvp.sql` against the disposable database. Some tests retain synthetic media for the preview. Run browser tests on a fresh stack or wait for the mail budgets to roll over if repeated runs reach the cap.

Only run the operator deletion command against a synthetic preview account and supply its canonical UUID. Deletion first revokes sessions, closes the upload gate and marks the media. The operator removes bytes through the Storage API and finishes marked media rows. It then removes the native user through Auth Admin. The final SQL transaction removes the Better Auth user, linked identities and profile and records the UUID tombstone. A retry after any failed step continues the same deletion. Immutable audit references remain. A deleting account can no longer use the app, obtain authenticated Data API access, refresh native sessions, or run owner media deletion and legacy password setup. The operator can complete or retry cleanup.

## Hosted boundary

OIDC discovery, asymmetric photographer and reader credentials, user permissions, Storage policies and guest streaming run locally. Supabase CLI lacks Custom OIDC registration. The standalone bridge verifies the application's original tokens again and translates them for the disposable legacy gateway. Neither the local signer nor its signing key belongs in the Next build. The hosted path is gated and only designed to pass the original asymmetric credentials. The first hosted check requires an approved HTTPS issuer registered with Custom OIDC in a disposable hosted project. Verify original photographer and reader tokens through both the Data API and Storage. Independent hosted work still includes real email delivery, native issuer retirement, legacy email changes and conflicts, and validation of provider-internal session revocation on the target version. Interactive OIDC login is outside the implemented flow.
