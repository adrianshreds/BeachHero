# BeachHero testing guide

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

Media takedown + retention: `cd apps/web && npm run test:media-takedown` (HERO-19; needs local Supabase with migration applied). Covers Storage RLS denial after removed status (including owner upload at removed keys), signed-URL invalidation after Storage API quarantine, per-event Storage leases (quarantine in flight blocks begin/purge; purge lease blocks reinstate; stale reclaim), begin→restore→complete reinstate with overwrite of planted destination bytes (rejected self/expired leave quarantine bytes; restoring resumes via reconcile after lease expiry; purge skips restoring; abandon stale restoring), retry-safe quarantine after injected copy/remove/record faults (after_copy then reinstate leaves quarantine absent), dual-location pending purge, durable `legacy_revoked_object_cleanups` (delete failure retry, already-gone complete, live vs removed vs unexpired), and owner withdrawal. HTTP content lifecycle checks run when `MEDIA_TAKEDOWN_HTTP_BASE_URL` (or `INVITE_HTTP_BASE_URL`) points at a running Next server; otherwise they skip. SQL suite: `supabase/tests/hero19_takedown_retention.sql` (includes lease, removed-key write, abandon, fixture harden, and SECURITY DEFINER ACL loop). Ops (manual): `npm run ops:purge-revoked-media`, `npm run ops:reconcile-quarantine`. Gallery suite documents the known limitation that non-takedown gallery exits do not revoke previously minted signed URLs.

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
