# BeachHero testing guide

## Current retirement verification

Run offline web commands from `apps/web` (no root package.json):

```bash
npm run smoke
npm run typecheck
```

Use scoped ESLint and `git diff --check` for changed files. Do not start services, build into a running `.next`, install packages, read credentials or run DB/Auth/Storage/browser checks without a separate explicit release. Local generated route types are not an application build or runtime proof.

`npm run smoke` currently includes `scripts/claims-retirement.test.mts` and `scripts/claims-navigation-retirement.test.mts`: actual transpiled action/loader/GET/HEAD fences, no-data legacy pages, rendered navigation and surviving private-preview permission states. Existing route-access tests preserve anonymous/wrong-role redirects and authorized-role deep-link gates. Render/VM tests do not prove whole-request no-Auth behavior, native HTTP status/cache, browser behavior, RLS or byte delivery.

### Required negatives and surviving controls

- `supabase/tests/identity_claims_retirement.sql` is authored for direct privileges/stubs/guards and retained-history checks; **not executed**. SQL role simulation is not genuine JWT proof. A TAP-aware runner must fail on `not ok`, and error paths must settle rollback/sessions.
- `supabase/tests/rls_security_negatives.sql` has a source-only retirement-negative update; preserve its unrelated security controls. It remains a stateful fixture, not safe on shared/nonempty historical targets.
- Separately released runtime work must cover direct RPC/table/view denials, stale privileged writes, nonempty historical invariance, concurrent cutoff/timeout rollback and exact fixture cleanup. Old runtime49bindings are obsolete and must not execute.
- Retain public gallery and authorized private preview positives; pending/withdrawn/foreign denial; upload/finalize, search/live consent, report/takedown, session eligibility and independent SurfHero checks. Matching/discovery must not create identity claims or points.

### CI and aliases — source-wired; runtime PENDING

The workflow `.github/workflows/supabase.yml` now unregisters the legacy identity-success and BeachHero-ranking SQL/API/claim-HTTP commands. The four package aliases `test:identity-claims`, `test:identity-claims-http`, `test:identity-claims-browser`, `test:beachhero-rankings` are removed, not redirected. Their source and historical schema/security markers remain for provenance; matching's no-claims/no-points negatives remain active.

CI source registers `node scripts/run-retirement-tap.mjs` for the unchanged `supabase/tests/identity_claims_retirement.sql`, plus offline `node --test scripts/retirement-ci.test.mjs`. The runner requires explicit `RETIREMENT_DATABASE_URL` (no fallback), disables psql rc/password prompts, uses stop-on-error and bounded subprocess output/time, and does not wrap the SQL's own transaction. It requires one nonzero matching TAP plan and consecutive passing assertions; not-ok, bailout, skip/TODO, missing/duplicate/mismatched plans, malformed output and subprocess failures all fail closed. Raw SQL output, stderr bodies, connection values, paths and exception text are never printed. Nonempty stderr also fails closed. A subprocess failure prints one line of safe metadata only: fixed `category`/`signal`/`error`/`stderr`/`severity` enums, a validated 0–255 exit `status`, and (psql runs with `VERBOSITY=sqlstate`) a `sqlstate` from a fixed allowlist plus a `line` only for `identity_claims_retirement.sql`; anything malformed or unrecognized becomes `unknown`/`other`/`none`. This metadata is a diagnostic hint, not acceptance or root-cause proof (offline-tested in `scripts/retirement-runner-diagnostics.test.mjs`, registered in the Supabase `validate` job and path filters). Inspect anything beyond it under separately scoped sanitized evidence handling. A client timeout/kill does **not** establish backend rollback, session quiescence or safe destructive cleanup; parent-owned failure settlement remains mandatory before a separately released runtime.

Invite HTTP, public/private media, matching, reports, sessions and independent SurfHero registrations remain. The invite-only owned Next child now has an EXIT cleanup trap, explicit readiness failure and wait/reap on exit; this is source authoring, not executed cleanup proof. Existing CI connection values are reused without introducing a default local target. No extension install, SQL edit or permission change was made to satisfy the runner.

**No workflow, SQL, DB/Auth/Storage, build, native HTTP or browser execution occurred in this wiring stage.** Installed pgTAP/operator prerequisites, rollback/session settlement, historical invariance/concurrency and surviving runtime controls remain blocked/pending separate review and release. Offline parser tests use synthetic TAP/transport results, not invented database acceptance.

Current status/holds: [PRODUCT.md](./PRODUCT.md#retirement-status-and-remaining-gates). Independent exact-candidate review then QA and coordinator acceptance remain mandatory; successful offline checks are not merge/deploy authority.

<details>
<summary>Historical pre-retirement test catalog — superseded, not commands to execute for current acceptance</summary>

The catalog below records the old identity-success contract and original tooling requirements. It is retained for provenance, not a claim those workflows remain product goals or that CI has been migrated. Defaults/ports and fixture cleanup in this history are not an execution grant.

Run checks from the directory that owns the script. There is **no root `package.json`** — web commands live in `apps/web`.

## Quick local matrix

| Layer | Command | Needs |
| --- | --- | --- |
| Offline schema contract | `node scripts/validate-supabase.mjs` | nothing |
| Web unit/smoke | `cd apps/web && npm run smoke` | nothing |
| Web typecheck / lint / build | `cd apps/web && npm run typecheck && npm run lint && npm run build` | `.env.local` for build if pages call Supabase |
| Local Supabase reset | `supabase start` then `supabase db reset` | Docker + Supabase CLI |
| SQL RLS suites | `psql … -f supabase/tests/<file>.sql` (see CI workflow) | local DB after reset |
| Authenticated API integration | `cd apps/web && npm run test:<name>` | local Supabase + env keys |
| Optional HTTP route smoke | `PUBLIC_ROUTES_BASE_URL=http://127.0.0.1:3000 npm run test:public-routes` | `npm run dev` or `npm start` |
| Optional auth redirect HTTP | `ROUTE_ACCESS_BASE_URL=http://127.0.0.1:3000 npm run test:route-access` | running Next server |

## Shared helpers

`apps/web/scripts/lib/supabase-test.ts` provides:

- Local URL / anon / service-role defaults (override with env)
- `createSignedInTestUser({ label, roles, displayName? })`
- `getBeachBySlug(client, slug)`

Prefer these helpers for new authenticated API tests so fixtures stay consistent and cleanup stays explicit.

## Security-sensitive coverage expectations

Authenticated matching API: `cd apps/web && npm run test:footage-matching` (HERO-16; needs local Supabase).

Find-footage + referral API: `cd apps/web && npm run test:find-footage` (HERO-24; needs local Supabase).

Invite HTTP claim journey: start the web app, then `INVITE_HTTP_BASE_URL=http://127.0.0.1:3000 npm run test:invite-http` (HERO-24; needs local Supabase + Next).

Independent identity claims: `cd apps/web && npm run test:identity-claims` (HERO-17; needs local Supabase). Covers explicit claims, concurrent retries, evidence, participant/moderator self-review, raw writes, consent withdrawal, rejection, dispute, revocation, private audits, sibling retarget, and concurrent dual-revoke / dispute-revoke / re-approval. The matching SQL suite is `supabase/tests/identity_claims.sql`; it rolls back its fixtures.

BeachHero monthly rankings: `cd apps/web && npm run test:beachhero-rankings` (HERO-18; needs local Supabase with the HERO-18 migration applied). Covers retry idempotency, duplicate same-day media, multiple beaches/days/month boundaries, dispute/revoke rollback and re-approval, archive freeze, and public/own-view privacy negatives. The SQL suite is `supabase/tests/beachhero_rankings.sql`; it rolls back its fixtures.

Private claim review media + claim page ACLs: start the web app, then `CLAIMS_HTTP_BASE_URL=http://127.0.0.1:3000 npm run test:identity-claims-http`. Verifies photographer byte streaming, independent moderator access only during a dispute, denial for anonymous/other accounts, unavailable media without Storage URL disclosure, and authenticated HTML for `/app/footage/[candidateId]` → `/studio/claims/[id]` → `/mod/disputes/[id]` action surfaces. Sessions use the local password test helper (not browser OTP). The suite skips when this URL is absent; CI sets it and runs against the production build.

### Browser OTP claim journey (HERO-17)

Executable browser coverage (not the password HTTP suite):

`CLAIMS_BROWSER_BASE_URL=http://127.0.0.1:3000 npm run test:identity-claims-browser`

Requires a running Next server, local Supabase + Mailpit (`:54324`), system Playwright (resolved via `PLAYWRIGHT_MODULE` env var or a resolvable `playwright` module), and Chromium (`CLAIMS_BROWSER_CHROMIUM`, default `/usr/bin/chromium`). **Playwright is not a repo dependency** — the suite skips when the base URL or Playwright module is missing. Do not treat `test:identity-claims-http` as browser OTP proof.

The browser suite signs in four synthetic users with real email OTP + onboarding, seeds narrowly owned authorized footage fixtures (service-role; not a photographer UI upload path), then exercises That’s me → photographer approve (independent evidence) → dispute → unrelated moderator resolve, photographer reject on a second capture day, anonymous redirect denial, cross-account photographer denial, participant-moderator self-review denial, and BeachHero ledger credit/reversal. OTP values are never logged. Cleanup deletes only the users/media/claims this suite creates.

Optional manual follow-up still useful before product acceptance: photographer **UI** upload/authorize (the automated browser path seeds the candidate) and a human pass on provisional claim UX.

When changing RLS, Storage, auth, media, rankings, matching, or moderation:

1. Add or extend an executable SQL test under `supabase/tests/`.
2. Wire it in `.github/workflows/supabase.yml`.
3. Add markers to `scripts/validate-supabase.mjs` so missing coverage fails offline CI.
4. Prefer negative tests (deny cross-user / anon) over happy-path-only.

Do **not** weaken RLS to make a test pass. Do **not** treat green CI as a substitute for human security review on Wave 4+ privacy work.

## CI

- **PR Gate** runs on every PR.
- **Web** workflow covers app checks.
- **Supabase** workflow is path-filtered to `supabase/**`, validator, and docs — run SQL suites locally when your PR only touches `apps/web` but still depends on schema assumptions.

</details>
