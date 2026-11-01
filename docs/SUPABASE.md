# BeachHero Supabase backend (HERO-5)

Secure shared PostgreSQL + Auth + Storage design for the **web-first** Next.js MVP. Types and policies are reusable later for Expo (`apps/mobile`) without redesigning trust boundaries.

## What you must configure

1. Create a Supabase project (staging first).
2. Copy project URL + **publishable/anon** key into `apps/web/.env.local` as `NEXT_PUBLIC_SUPABASE_*`.
3. Keep the **service role** key only in server environments (never `NEXT_PUBLIC_` / `EXPO_PUBLIC_`).
4. In Auth settings, enable **Email OTP / magic link code** as the default sign-in. Do not require passwords at signup. Optional password enrollment is a Supabase Auth credential update from Settings (HERO-6 UI) — not a custom DB password column.
5. Apply migrations: `supabase db push` or CI-linked migration workflow. Do not deploy production without review.

This repository does **not** embed live secrets.

## Local commands

```bash
# Optional: local stack (Docker required)
npx supabase start
npx supabase db reset   # applies migrations + seed.sql

# Structural contract
PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls_policy_contract.sql

# Role matrix: anon / surfer / photographer / moderator (incl. private media deny)
PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls_access.sql

# Always available offline:
node scripts/validate-supabase.mjs
```

Local `psql` URLs above are the default Supabase CLI demo credentials for Docker-only development. They are not production secrets and must never be reused in a hosted project.

## Design decisions

| Decision | Choice |
| --- | --- |
| Identity | `auth.users` + `public.profiles` (trigger on signup) |
| Roles | `user_roles` allows surfer **and** photographer; moderator separate |
| Passwords | Supabase Auth only — no app password columns |
| SurfHero hours | `surf_sessions` with `purpose = surf_hours`, `source = self_reported` (future `native_geofence`) |
| Find footage | `footage_search_requests` with `purpose = media_discovery` — **not** ranking-eligible |
| Capture vs upload | `capture_*` fields distinct from `uploaded_at` |
| Referral links | `referral_tokens` stores **hash only**, expiry + revoke |
| Private media | Bucket `media-private`; surfers get previews only via authorized candidates + **signed URLs** from trusted server |
| Public media | Bucket `media-public` + `media_public_gallery` view |
| BeachHero scoring | Ledger unique on `(surfer, photographer, beach, capture_local_date)` where active |
| Overlap abuse | Exclusion constraint on active/submitted surf session time ranges |
| Live attendance | Not modeled; no public presence tables |

## Table map

- `profiles`, `user_roles`
- `beaches`
- `surf_sessions` — manual/native hours path
- `footage_search_requests` — private discovery path
- `referral_tokens`, `surf_drops`, `media_assets`
- `footage_candidates`, `identity_claims`
- `beachhero_connection_ledger`, `surfhero_monthly_standings`
- `moderation_reports`, `moderation_actions`, `session_audit_events`

## RLS summary (deny by default)

- Guests: public beaches + approved public media/rankings views only.
- Surfers: own sessions, own discovery requests, authorized candidates, own claims.
- Photographers: own drops/media/tokens/claims to review; **cannot** read other users’ private session/discovery timestamps.
- Moderators: review queues and takedown actions.
- Service role: server-only matching job (HERO-16) and signed URL minting after authorization checks.

## Scoring rules encoded

**SurfHero:** only `surf_sessions` in eligible/approved states contribute minutes to `surfhero_monthly_standings` (populated by trusted jobs in later issues). Discovery requests never write standings.

**BeachHero:** on `identity_claims.status = approved`, trigger inserts one ledger point; partial unique index prevents duplicates for the same surfer×photographer×beach×capture day; reversals supported.

## Security notes for later issues

- HERO-6: OTP UI + optional password via Auth API.
- HERO-16 matching: run with service role; insert `footage_candidates` with `pending_auth` / `visible_to_surfer` only when share rules allow; never return discovery `approx_*` times to photographers.
- HERO-24: resolve referral by hashing presented token server-side; prefill only.

## Acceptance (HERO-5)

- [x] Idempotent SQL migrations for schema, RLS, storage
- [x] Seed fixtures for public beaches
- [x] Documented schema + env guidance
- [x] Offline validation script
- [x] SQL contract tests for constraints/RLS flags
- [x] Runtime RLS role matrix (`supabase/tests/rls_access.sql`) against local Supabase (`db reset`)
- [x] Security-definer helpers to avoid RLS recursion on media ↔ candidates / profiles

Migrations (repeatable via `supabase db reset`):

1. `20261101172000_init_schema.sql` — tables, constraints, scoring trigger, gallery view
2. `20261101172100_rls_policies.sql` — RLS + role helpers
3. `20261101172200_storage_buckets.sql` — `media-public` / `media-private` / `avatars`
4. `20261101172300_fix_rls_recursion.sql` — break recursive policy joins
