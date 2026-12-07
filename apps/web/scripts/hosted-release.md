# BeachHero production runtime

Use the hosted branch with the public origin `https://beachhero.app`. Better Auth issues the browser session and short-lived asymmetric gateway credentials. Supabase Auth remains available to prove ownership of a pre-existing native account by email. With the hosted issuer pinned in the database, native sessions cannot use photographer data and media actions. Public sign-up and password setup use Better Auth.

## Prepare the backend

1. Confirm a backup can be restored before applying the reviewed migration set. Use a Supabase backend whose Data API and Storage accept the configured Custom OIDC issuer, including the `beachhero_media_reader` role. The private media bucket and service-wide cap must support 150,000,000 bytes. Preserve original/revision identity and test Storage's version-specific authenticated reads. A standalone object bucket without the Postgres Storage policies and revision contract cannot replace it directly.
2. Use a separate, non-superuser, non-BYPASSRLS `bh_better_auth_app` login on a TLS direct or session-mode PostgreSQL connection. Grant only `beachhero_identity_bridge`, `beachhero_clip_verifier`, and `beachhero_profile_avatar_writer`. The operator creates the private `better_auth` schema, grants USAGE, and grants CREATE temporarily for initialization. Do not expose this schema in the Data API. Keep existing role ownership and privilege boundaries if upgrading an initialized database.
3. Once the normal migrations and the new hosted migration are applied, initialize the Better Auth tables and the issuer key using the restricted login. From `apps/web`, load the runtime configuration securely and run `node --experimental-strip-types scripts/prepare-hosted-identity.mts --apply`. This installs tables and prepares the public key. It sends no mail. Remove CREATE on the auth schema from the runtime login after successful preparation.
4. Register `https://beachhero.app` in Supabase **Third-Party Auth → Custom OIDC**. Its discovery and JWKS must be reachable through the same trusted ingress as the site. The operator pins the exact issuer and API URL, with no trailing slash, in `beachhero_private.hosted_identity_gateway(issuer, audience)`. Leave that setting empty on older or local runtimes. Pinning switches off native application access, so apply it only during the reviewed cutover. Verify native mailbox proof with the exact `https://beachhero.app/auth/link-existing/callback` redirect and the custom access-token hook. Native registration should be disabled. Do not depend on the native password verification hook for Better Auth sign-in.
5. Prepare any older public renditions and record the separate readiness audit before switching the public site. Verify provider acceptance with the application's real user and reader credentials in both the Data API and Storage before declaring the deployment ready. The synthetic checks do not substitute for this.

## Run the app

From `apps/web`, install locked dependencies with `npm ci` and build with `npm run build`. Inject the actual public Supabase API URL, publishable key and, if used, restricted Maps browser key into the build. Inject server secrets only into the runtime. Run `node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3000` as the same supported Node/Linux user that passed the media-worker checks. Set the runtime values using the host's secret configuration where applicable.

| Setting | Production value |
| --- | --- |
| `BEACHHERO_DEPLOYMENT` | `hosted` |
| `APP_ORIGIN`, `BEACHHERO_OIDC_ISSUER` | `https://beachhero.app` |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Exact HTTPS API origin and its publishable key |
| `BEACHHERO_AUTH_DB_URL`, `BETTER_AUTH_SECRET` | Restricted TLS session login and an independently generated persistent signing secret |
| `BEACHHERO_INGRESS_KEY` | 32 random bytes in hex, shared only with the protected reverse proxy |
| `BEACHHERO_MAIL_MODE` | `smtp` |
| `BEACHHERO_SMTP_HOST`, `BEACHHERO_SMTP_PORT`, `BEACHHERO_SMTP_USER`, `BEACHHERO_SMTP_PASS`, `BEACHHERO_MAIL_FROM` | Approved sender and TLS SMTP provider. Use STARTTLS on 587 where supported |
| `BEACHHERO_MAIL_ALLOWED_RECIPIENTS` | Omit for public registration. An explicit list keeps the site restricted to those addresses |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Browser key for the surf-beach Google map, set in the app's runtime environment (read per request, no rebuild). In Google Cloud restrict it to the Maps JavaScript API and to the HTTP referrers of the production site (`https://beachhero.app/*`); the project needs billing and that API enabled. Without it, or if Google refuses it, pages show the beach list instead |

The trusted HTTPS proxy must strip public values of `X-BeachHero-Ingress-Key`, `X-BeachHero-Client-IP` and any forwarded client/host/scheme headers, derive the peer address using its trusted proxy topology, and set the app's ingress key and one client IP. Preserve the public host and scheme for Next actions. Block untrusted direct access to the Node listener. Logs and errors must omit the ingress key and query strings from both email callback paths. Confirm the ingress accepts and streams 150,000,000-byte requests without truncation and allows time for isolated media verification. The native signing key, preview token bridge, preview reader credentials and test inbox do not belong in this distribution.

Run `node --experimental-strip-types scripts/check-media-isolation.mts` with the deployed Node user and filesystem. The clip path uses FFmpeg and FFprobe, bubblewrap, prlimit and working unprivileged Linux namespaces. Validate a real-size upload and a 20-second clip, plus guest playback, seeks, downloads and repeat browser-bound sign-in before enabling the public origin. A host that cannot run this sandbox or store 150,000,000 bytes cannot run the full MVP with this package.

## VPS provisioning checklist

- Use a supported x86-64 or ARM64 Linux distribution with Node 22.23.5 or a tested compatible Node 22 patch. On Debian/Ubuntu the required packages are `ffmpeg`, `bubblewrap`, `util-linux` (for `prlimit`), and `ca-certificates`. FFmpeg needs H.264/AAC encoding and MP4/MOV/WebM demuxing, plus the scale filter's `reset_sar` option. Ubuntu 26.04 LTS includes FFmpeg 8 with this option. Ubuntu 24.04's stock FFmpeg 6 predates the option. Keep kernel/AppArmor user-namespace restrictions compatible with the sealed worker, and run the app and worker under the same dedicated unprivileged service account.
- Run the Node listener on a private loopback port, for example `127.0.0.1:3000`. Open 443 for HTTPS and 80 only for redirect/certificate issuance. Restrict SSH to administrative access. Allow outbound DNS, HTTPS to Supabase, verification-required PostgreSQL TLS on the chosen direct/session port, and SMTP submission with TLS. Do not open PostgreSQL or the Node port to the public Internet.
- Configure a valid certificate for `beachhero.app` and a trusted reverse proxy that overwrites the ingress headers documented above, streams request bodies, and allows the full 150,000,000-byte request and the bounded publication window. The Supabase publishable key grants no operator role. Runtime SMTP, database, signing and ingress secrets stay on the VPS and out of ZIPs, build logs and shell arguments.
- Provision the authorized Supabase Pro project before cutover. Enable Custom OIDC, verify the reader and photographer through both services, enable native ownership-proof redirect and hook, and set both the Storage-wide limit and private media bucket to 150,000,000 bytes. Keep bucket history disabled. Verify 20-second AAC media and exact byte limits through the final ingress and actual Storage. Verify the production-only Google Maps browser key and public policy separately.

## Disposable rehearsal

Run from `apps/web` on a host with the app's media tools, Chromium, Docker, and Supabase CLI 2.122.0.

```sh
node --experimental-strip-types scripts/launch-better-auth-preview.mts --hosted-checks APP_PORT SUPABASE_PORT_BASE
```

The rehearsal binds a generated certificate for `beachhero.app` to the machine's loopback interface on app port plus 2. It reserves plus 3 for the HTTPS Data API/Storage test endpoint and plus 4 for the local PostgreSQL TLS adapter. The Chromium process maps only the tested site to loopback and trusts only the generated certificate key. Supabase CLI has no Custom OIDC registration option. The test boundary independently verifies the application's unchanged RS256 tokens before making the equivalent request to the isolated CLI project. The adapter, fake SMTP server and local signing material are test-only.
