# HERO-1 Better Auth preview

Use Node 22, the Supabase CLI, Docker, psql and Chromium. For a disposable Supabase stack, copy the checked-in config, migrations and seed into a separate working directory. Give it its own project ID and unused API, DB, inbox and SMTP ports. Use a Docker bridge with IPv6 off and loopback-only published ports.

```sh
docker network create --driver bridge --ipv6=false \
  --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 bh-better-auth-loopback
supabase --workdir "$preview_stack" start --network-id bh-better-auth-loopback
```

This preview uses app port 38461 and Supabase ports 64621 (API), 64622 (DB), 64624 (inbox) and 64625 (SMTP). Enable the SMTP port in the copied config. Check that all listeners are loopback-only. Apply migrations before running the setup script. Use the private local CLI environment for the variables below. Keep the generated environment outside the repository with file mode 0600.

```sh
cd apps/web
npm ci
umask 077
# Set these from the disposable config and supabase status -o env.
# APP_ORIGIN, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
# SUPABASE_DB_URL, BEACHHERO_LOCAL_JWT_SECRET, BEACHHERO_TEST_SMTP_PORT.
node node_modules/tsx/dist/cli.mjs scripts/setup-better-auth-preview.mts "$private_dir/preview.env"

# Start the app with preview.env only, without the test operator variables.
set -a
. "$private_dir/preview.env"
set +a
npm run build
npm run start -- --hostname 127.0.0.1 --port 38461
```

Open [the local app](http://127.0.0.1:38461/) and [Mailpit](http://127.0.0.1:64624/). Use a unique address ending in `@example.test`. Open the link in the browser that requested it. Settings requests its own fresh link before showing the password form. A successful password replacement revokes the older sessions and returns to sign-in.

For tests, use a separate terminal with the private preview environment, `APP_URL`, `MAILPIT_URL`, `SUPABASE_DB_URL`, and the disposable `SUPABASE_SERVICE_ROLE_KEY` for fixture setup. Run `npm run test:browser`. The browser tests retain synthetic Better Auth and legacy-ownership fixtures in this disposable stack so the preview has data. For `npm run test:integration`, first provision its separate native Supabase reader with `scripts/create-media-reader-fixture.mts` and source that script’s private output in the test terminal. The app uses the Better Auth confidential reader it received during setup. Run `supabase/tests/scaled_back_mvp.sql` against the same isolated database to check policies.

## Integration boundary

Better Auth issues and consumes real links, verifies mailbox ownership, stores sessions, and manages passwords. Its provider publishes real OIDC discovery and public signing keys. The reader exchanges its confidential client credentials for a real signed access token. The app verifies issuer, audience, signature and reader claims before using it. Real local Postgres and Storage enforce the existing reader and user permissions. Guest and upload requests go through the normal app pages.

The Supabase CLI cannot register a custom OIDC issuer. For this preview only, the app re-signs locally verified claims with the disposable gateway’s JWT secret. An actual hosted integration must register an approved HTTPS issuer in Supabase Third-Party Auth and verify the original signed human and reader tokens against Data API and Storage without that adapter. The prototype exposes discovery, public keys and the confidential reader token endpoint. It uses server-issued photographer tokens and does not implement an interactive OIDC client login.

New photographers get a canonical UUID automatically. The regression test stages a synthetic legacy subject against a specific UUID, then proves mailbox ownership through a real sign-in and verifies the existing object path. A real legacy ownership-transfer workflow, old-issuer access cutover, and external mail delivery need separate implementation and approval. Keep the preview confined to loopback.
