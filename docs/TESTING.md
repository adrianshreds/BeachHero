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
- `createSignedInTestUser({ label, roles, displayName?, confirmAdult? })` — confirms pilot adults by default via service role (`confirmAdult: false` for 18+ negatives)
- `getBeachBySlug(client, slug)`

Prefer these helpers for new authenticated API tests so fixtures stay consistent and cleanup stays explicit.

## Security-sensitive coverage expectations

Authenticated matching API: `cd apps/web && npm run test:footage-matching` (HERO-16; needs local Supabase).

Find-footage + referral API: `cd apps/web && npm run test:find-footage` (HERO-24; needs local Supabase).

Abuse limits + adult gate + retention: `cd apps/web && npm run test:abuse-limits` (HERO-19 B1; needs local Supabase). Ops purge: `npm run ops:purge-search-retention` (service role only).

Invite HTTP claim journey: start the web app, then `INVITE_HTTP_BASE_URL=http://127.0.0.1:3000 npm run test:invite-http` (HERO-24; needs local Supabase + Next).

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
