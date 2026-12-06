# HERO-1 Better Auth lifecycle preview

This launcher is for an isolated local worktree with Node 22, Supabase CLI 2.122.0 and local Linux Docker Engine 28 or newer. Docker documents that older engines can expose loopback-published ports to peers on the same network. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/) Start from a shell without `NODE_DEBUG` or operator database, service-role or signing credentials. Next's production dotenv files must be absent from this worktree.

```sh
cd apps/web
npm ci
node --experimental-strip-types scripts/launch-better-auth-preview.mts
```

Run the launcher directly so its environment check runs before any process wrappers spawn commands.

The default app is [127.0.0.1:38467](http://127.0.0.1:38467/) and the [test inbox](http://127.0.0.1:64924/) is on port 64924. To choose other ports, run `node --experimental-strip-types scripts/launch-better-auth-preview.mts APP_PORT SUPABASE_PORT_BASE`. The bridge uses app port + 1. Supabase uses base + 1 for API, +2 for the database, +4 for the inbox and +5 for SMTP.

The launcher creates a new disposable Supabase project on its own Docker network with IPv4 loopback bindings and IPv6 disabled. It checks the network before starting Supabase, then verifies the published ports before reading any credentials or creating synthetic accounts. The build receives public Supabase settings. The fixture setup receives the operator database connection. The app receives a restricted database role, and the separate bridge receives the native signing key. The launcher directly supplies each process's allowed environment and never prints credentials.

Press Ctrl-C to stop the preview and remove its disposable project. If a stop or verification step fails, the launcher reports the project, network, and which resources remain or could not be checked. It keeps the private work directory with its Supabase config for recovery. Once Docker is available, check those exact resource names before retrying cleanup. Use the reported directory, network and project with `supabase --workdir WORKDIR --network-id NETWORK stop --project-id PROJECT --no-backup`, then remove the reported dedicated network if it remains after confirming its `com.beachhero.preview.project` label matches the project. Keep the directory until cleanup is verified. Run the launcher again to create a clean database on a new loopback network. The Supabase database reset command uses a different container creation path, which can expose the database on all interfaces.

Use a unique `@example.test` mailbox and open emailed links in the browser that requested them. Existing synthetic native photographers can use the default sign-in form. After verifying the Better Auth link, a confirmed native mailbox prompts the photographer to request and redeem a separate native PKCE link. BeachHero uses the native session's verified ID, closes that temporary session and checks that the mailbox still identifies exactly one native account before saving the mapping. Signup allocates a UUID only when the verified mailbox has no confirmed native candidate. Returning photographers with an established mapping can continue after one link. The mapping uses a fixed identity realm independent of the site's web origin. OIDC discovery uses its separately configured issuer URL. Settings requires its own one-use email proof to enable or replace a password.

A conflict between two existing accounts, or more than one confirmed native account for a mailbox, stops sign-in and preserves the existing mappings. Recovery requires separate approval and verified ownership of both accounts, followed by an explicit decision about the data under each UUID. This preview has no reassignment or merge tool. If a temporary native session cannot be revoked after retry, the callback fails before creating a mapping. A hosted rollout must keep native ownership proof available for eligible photographers and define the cutover for parallel native signup and later issuer retirement.

Database-backed fixed windows admit 24 mail requests and 30 password attempts per client every 15 minutes. All local requests share the allowance of the direct loopback listener. The client allowance is charged first, even if a later limit refuses the attempt. Mail has a six-per-mailbox limit every 15 minutes across sign-in, Settings and account linking, plus global limits of 40 per hour and 90 per day. Passwords have a separate six-per-mailbox limit every 15 minutes and global limits of 150 per hour and 500 per day. Suppressed email requests receive the same notice, and failed password attempts receive the same error. Bucket identifiers use keyed hashes.

Hosted operation needs a trusted proxy that strips incoming client-address headers, derives a normalized address from a verified peer and forwards it through a protected ingress. Block direct access to the app server and validate proxy topology before using network addresses for client allowances.

## Real email sign-in (smtp mode, Phase 1)

By default (`BEACHHERO_MAIL_MODE` unset or `fixture`) sign-in email goes to the preview's own loopback inbox and only `@example.test` addresses work. `smtp` mode sends the sign-in link through a real provider to a short, admin-provisioned list of addresses. It is for an isolated local preview only. Any other mode value stops the launcher, and the two modes never fall back to each other.

Set these in the launcher's private shell environment. Nothing goes in a file, an argument, the repo, the chat or a shared folder.

| Name | Meaning |
|---|---|
| `BEACHHERO_MAIL_MODE` | `smtp` |
| `BEACHHERO_SMTP_HOST`, `BEACHHERO_SMTP_PORT` | Provider host name and port. 465 is implicit TLS. Every other port must upgrade with STARTTLS and is refused if the server will not |
| `BEACHHERO_SMTP_USER`, `BEACHHERO_SMTP_PASS` | Provider login |
| `BEACHHERO_MAIL_FROM` | One bare sender address the provider lets that login send from. `@example.test` is refused |
| `BEACHHERO_MAIL_ALLOWED_RECIPIENTS` | Exact approved addresses separated by commas or spaces: at most 10, no wildcards or domains, no `@example.test` |
| `BEACHHERO_SMTP_CA_FILE` | Optional. A PEM file that adds trust for one private certificate authority to the SMTP connection only. Certificate checks stay on. Needed only to rehearse against a synthetic server |

A missing or invalid value stops the launcher before anything starts and names the variable, never its value. Only the app process receives these settings: the build, setup, bridge and every test process refuse them, and `--checks` ignores them and always uses the synthetic inbox.

From `apps/web`, use approved provider settings and the approved recipient in a private shell. Read credentials and addresses without echoing them or putting them in shell history:

```sh
read -rsp 'SMTP password: ' BEACHHERO_SMTP_PASS; echo
read -rsp 'SMTP login: ' BEACHHERO_SMTP_USER; echo
read -rsp 'Approved sender address: ' BEACHHERO_MAIL_FROM; echo
read -rsp 'Approved recipient address: ' BEACHHERO_MAIL_ALLOWED_RECIPIENTS; echo
export BEACHHERO_MAIL_MODE=smtp BEACHHERO_SMTP_HOST=smtp.example-provider.com BEACHHERO_SMTP_PORT=587
export BEACHHERO_SMTP_USER BEACHHERO_SMTP_PASS BEACHHERO_MAIL_FROM BEACHHERO_MAIL_ALLOWED_RECIPIENTS
node --experimental-strip-types scripts/launch-better-auth-preview.mts APP_PORT SUPABASE_PORT_BASE
```

Replace `smtp.example-provider.com` and `587` with the provider’s host and port. Use unused ports so the earlier preview can stay running. Exit the private shell to clear these values after stopping the preview. The launcher prints only `Real mail: smtp mode, N approved recipients`. Anyone who is not on the list can still type an address on the sign-in page: they get the same notice and no email, and the attempt still counts against the usual limits. There is no self-enrolment. To change the list, stop and start the preview.

What to expect:

- The emailed link points at the preview's own address (`APP_ORIGIN`, on 127.0.0.1). It opens only on this computer and only in the browser that requested it. A phone needs the hosted work below.
- The email is in English or Spanish to match the language chosen on the sign-in page, with the link as plain text and as one button, and no images or tracking.
- The usual limits apply before anything is sent: 6 per address and 24 per client per 15 minutes, 40 per hour and 90 per day overall. The provider's own limits may be lower and would then win: this is unverified.
- If the provider refuses (wrong password, closed port, refused certificate, timeout), the visitor still sees the neutral notice. The launcher prints one line, `[mail] sign-in email not sent: connect|auth|rejected|timeout|tls|other` (or `not-allowed`), with no address, link or password. A refused certificate on port 465 can show as `timeout`.
- An approved address is answered a little slower than an unapproved one because the email is sent during the request, so response time can reveal who is on the list. The list is small and private, so this is accepted for Phase 1.
- "Link my existing account" (`sendLegacyLinkAction`, the confirmation sent by Supabase Auth) stays synthetic-only. Real delivery of that email needs Supabase Auth SMTP and belongs to Phase 2.
- Every start creates a fresh disposable project, so accounts, demo data and Google Maps origins tied to an earlier port are not carried over. Choose the same `APP_PORT` as an origin you have already approved with Google; the data starts empty.

Rehearse the whole flow with nothing real: `node --experimental-strip-types scripts/real-mail-rehearsal.mts APP_PORT SUPABASE_PORT_BASE` starts a synthetic TLS mail server and the preview in smtp mode, then checks English and Spanish links, same-browser sign-in, another browser being refused, sign-out and repeat, an unapproved address, and a wrong provider password. It prints no address or password.

Not in Phase 1: hosted sign-in (the hosted identity and token trust are still blocked, see HERO-1), real existing accounts, a chosen mail provider and its SPF, DKIM and DMARC setup, per-visitor rate limits behind a proxy, and open registration.

## Beach map and check-ins

`/map` shows recent check-in totals to guests and lets a signed-in account check in at one beach, change, or leave. A check-in lasts two hours by default. An operator can set 15 minutes to 12 hours with `update beachhero_private.check_in_settings set lifetime = interval '3 hours';`. It applies to check-ins confirmed afterwards. No position is sent or stored: the browser compares one foreground reading with the OpenStreetMap outlines in `src/lib/beach-geography.ts`, which are estimates. Uvita has no mapped beach outline and is chosen by hand.

The interactive map needs `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` in the launcher's environment, supplied by a secret store. A Google Maps demo key is enough for testing. The launcher passes it only to the app process. It is a browser key, so every visitor's browser can read it: restrict it in Google's console before any wider use. Google receives the public beach positions and the map area on screen. Without the key, or when Google fails, the beach list and every action still work. `--checks` ignores a real key and stands in for Google.

The runner clears the mail allowance counters in its own disposable stack before the beach map, language and public-profile suites. The tests themselves never edit the counters.

## One-shot verification (CI and local)

`--checks` uses the same disposable project to run the SQL policy tests, the lifecycle suite and the publication, mobile, landing, beach map, language and public-profile browser suites once, then removes it. It exits non-zero if any step fails, any test is skipped or the run is interrupted. Each process receives only its own generated credentials. The Node mobile browser test runner provisions a signed-in synthetic account for the clip-duration workflow. Its signing credentials stay outside Chromium. It also needs `psql`, FFmpeg, bubblewrap, `prlimit` and Playwright's Chromium.

```sh
cd apps/web
npm ci
npx playwright install --no-shell chromium
node --experimental-strip-types scripts/check-media-isolation.mts
node --experimental-strip-types scripts/require-all-tests.mts test
node --experimental-strip-types scripts/launch-better-auth-preview.mts --checks
```

Optional ports follow the flag, as in `--checks APP_PORT SUPABASE_PORT_BASE`. CI runs on Ubuntu 26.04. The isolation check fails when the host refuses the clip sandbox, as stock Ubuntu 24.04 does through its AppArmor restriction on unprivileged user namespaces. Changing that is a host security decision and no script here does it.

## Tests and deletion

With the preview running, the sign-in smoke test needs only the two loopback URLs and Chromium.

```sh
APP_URL=http://127.0.0.1:38467 MAILPIT_URL=http://127.0.0.1:64924 \
  node --experimental-strip-types --test --test-name-pattern='local Better Auth signup' scripts/photographer-signup.browser.mts
```

The full browser, integration and operator checks use separately scoped fixture credentials. Synthetic media may remain in the disposable preview until the launcher stops. Start a clean preview if repeated mail requests fill the local allowance.

Only run the operator deletion command against a synthetic preview account and supply its canonical UUID. Deletion first revokes sessions, closes the upload gate and marks the media. The operator removes bytes through the Storage API and finishes marked media rows. It then removes the native user through Auth Admin. The final SQL transaction removes the Better Auth user, linked identities and profile and records the UUID tombstone. A retry after any failed step continues the same deletion. Immutable audit references remain. A deleting account can no longer use the app, obtain authenticated Data API access, refresh native sessions, or run owner media deletion and legacy password setup. The operator can complete or retry cleanup.

## Hosted boundary

OIDC discovery, asymmetric photographer and reader credentials, user permissions, Storage policies and guest streaming run locally. Supabase CLI lacks Custom OIDC registration. The standalone bridge verifies the application's original tokens again and translates them for the disposable legacy gateway. Neither the local signer nor its signing key belongs in the Next build. The hosted path is gated and only designed to pass the original asymmetric credentials. The first hosted check requires an approved HTTPS issuer registered with Custom OIDC in a disposable hosted project. Verify original photographer and reader tokens through both the Data API and Storage. Independent hosted work still includes real email delivery, native issuer retirement, legacy email changes and conflicts, and validation of provider-internal session revocation on the target version. Interactive OIDC login is outside the implemented flow.
