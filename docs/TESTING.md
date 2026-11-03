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

Private claim review media + claim page ACLs: start the web app, then `CLAIMS_HTTP_BASE_URL=http://127.0.0.1:3000 npm run test:identity-claims-http`. Verifies photographer byte streaming, independent moderator access only during a dispute, denial for anonymous/other accounts, unavailable media without Storage URL disclosure, and authenticated HTML for `/app/footage/[candidateId]` → `/studio/claims/[id]` → `/mod/disputes/[id]` action surfaces. Sessions use the local password test helper (not browser OTP). The suite skips when this URL is absent; CI sets it and runs against the production build.

### Manual browser gap — OTP → claim (not automated)

There is **no Playwright/Cypress harness** in this repo. Cover the missing browser OTP path manually before accepting HERO-17:

1. `supabase start` + `supabase db reset`, then `cd apps/web && npm run dev` (or production `npm run build && npm start`).
2. In a clean browser profile, open `/sign-in`, enter a new surfer email, complete the email OTP from Mailpit (`http://127.0.0.1:54324`), finish onboarding as **surfer**.
3. In a second profile, OTP sign-in as a photographer, create a drop/upload with a known beach + capture day, authorize a footage candidate for the surfer (or use a referral/find-footage path that yields `visible_to_surfer`).
4. As the surfer: open `/app/footage/[candidateId]`, confirm private preview, submit **That’s me** with a short message → lands on `/app/claims/[id]` as `requested`.
5. As the photographer: open `/studio/claims/[id]`, confirm private preview, approve with independent method + note + checkbox (reject path once in a separate fixture).
6. As the surfer: dispute the approval from `/app/claims/[id]`.
7. As a third OTP user with **moderator** (not a participant): open `/mod/disputes/[id]`, confirm preview, resolve approved or rejected with independent evidence.
8. Confirm BeachHero: one active ledger point only while a qualifying approval exists; dispute/revoke clears it when no sibling approval remains.
9. Negative checks: anonymous `/app/footage/...` redirects to sign-in; a non-participant photographer cannot open the claim; a participant-moderator cannot resolve their own dispute.

Keep this gap listed on the PR until a real browser E2E exists.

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
