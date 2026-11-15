# BeachHero Supabase backend

## Current contract — retirement candidate, not an applied migration

See [PRODUCT.md](./PRODUCT.md#retirement-status-and-remaining-gates) for exact source/runtime limitations. The forward `20261110110000_retire_identity_claims.sql` is authored and source-reviewed, **not executed**. Do not infer installed DB privileges or a definitive cutoff from its source.

- Active flow: capture/upload with beach-local capture metadata → moderation → approved public gallery discovery. Optional consented private matching/preview requires explicit media authorization, never identity verification.
- `profiles`, roles, beaches, surf sessions, discovery requests, drops, media, referrals, footage candidates and moderation/audit records retain their independent purposes. SurfHero eligible-hours ranking is unchanged.
- The retirement migration stubs request/transition identity RPCs and BeachHero month-close, revokes product access to historical claim/event/score tables and scoring views (including column grants), guards stale feature writes and disconnects the claim-award trigger. It does not drop historical tables, enums, functions or data, invent replacement points or rewrite histories.
- Retained identity claims/events, connection ledger, month closures and archives are **historical schema**, not active product APIs. Their old descriptions below explain lineage only. JWT/Auth claims, copyright complaints, media ownership/credit and reports/takedown are not retired.
- Preserve private media authorization, live consent, pending/withdrawn denial, report/eligibility boundaries and server-only Storage resolution. Removing identity-dispute preview access does not grant moderators a replacement private-media access path. Backend access/revocation and takedown holds remain.

### Required verification / operations authority

No reset, migration, Auth/Storage call or service start is authorized by this guide. An execution release must name an exclusive disposable endpoint, owner, fixtures, deadline, failure recovery and cleanup; never fall back to shared 543xx, production or existing Next 3000. Old runtime49bindings are obsolete and must not run. Preserve historical rows/FKs; retention/export/erasure needs separate scope, not DROP CASCADE.

Required engine evidence includes effective overload/ACL/trigger inventory, actual migration/TAP, genuine client denials and service stale-write guards, nonempty historical upgrade invariance, lock-timeout rollback and observed old-writer cutoff. Fresh empty-schema assertions are not upgrade/concurrency proof. Required surviving positives/negatives include public/private bytes, withdrawal/foreign denial, upload, search/consent, reports/takedown and SurfHero.

Current offline boundaries and pending CI/alias migration are documented in [TESTING.md](./TESTING.md). No SQL/CI or runtime-contract edits occur in this docs stage.

<details>
<summary>Historical pre-retirement HERO-5–18 backend notes and completion record — superseded, not execution instructions</summary>

Everything below is retained historical evidence, including old claim/scoring RPC behavior, grants, local commands and checked acceptance items. It does not describe the new candidate's intended active APIs, prove its runtime state or authorize replaying legacy success fixtures.

# Historical BeachHero Supabase backend (HERO-5)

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

# Negative write/escalation tests (PR #4 security review)
PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls_security_negatives.sql

# Follow-up regressions (approved media lock + profile/ranking privacy)
PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls_followup_regressions.sql

# Cross-photographer private media denial (HERO-9)
PGPASSWORD=postgres psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
  -v ON_ERROR_STOP=1 -f supabase/tests/rls_media_ownership.sql

# Always available offline:
node scripts/validate-supabase.mjs
```


GitHub Actions (`.github/workflows/supabase.yml`) runs the offline validator **and** boots local Supabase to execute `db reset` plus all SQL RLS suites above.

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
| Private media | Bucket `media-private`; surfers get previews only via `footage_inbox` + app content proxies (never raw `media_assets` Storage paths) |
| Public media | Upload to `media-private` first; trusted publish to `media-public` only after moderation (`public=false` bucket + approved-object SELECT) |
| BeachHero scoring | Ledger unique on `(surfer, photographer, beach, capture_local_date)` where active; raw ledger not world-readable |
| Referral resolve | `resolve_referral_token(hash)` only — no authenticated SELECT of token hashes |
| Session length | No hard 18h reject; `duration_anomaly` + auto `needs_review` for long submits; overlap exclusion remains |
| Confirmation / eligibility | Surfer `confirm_surf_session` (yes/no/skipped); only moderators set `eligible` + freeze `eligible_minutes` via `review_surf_session_eligibility`; no self-review |
| Overlap abuse | Exclusion constraint on active/submitted surf session time ranges |
| Live attendance | Not modeled; no public presence tables |

## Table map

- `profiles`, `user_roles`
- `beaches`
- `surf_sessions` — manual/native hours path
- `footage_search_requests` — private discovery path
- `referral_tokens`, `surf_drops`, `media_assets`
- `footage_candidates`, `identity_claims`, `identity_claim_events`
- `beachhero_connection_ledger`, `beachhero_month_closures`, `beachhero_month_archive_entries`, `surfhero_monthly_standings`
- `moderation_reports`, `moderation_actions`, `session_audit_events`

## RLS summary (deny by default)

- Guests: public beaches + approved public media/rankings views only.
- Surfers: own sessions (draft/submitted/needs_review only), own discovery requests, authorized candidates, claim requests — **cannot** self-approve claims, mark sessions eligible, forge candidates, or set `native_geofence`.
- Photographers: own drops/media/tokens; decide claims on **their** media; authorize candidates on own media; **cannot** read other users’ private session/discovery timestamps or self-approve moderation.
- Moderators: review queues, publish media, takedown actions, eligibility decisions.
- Service role: matching job inserts (`footage_candidates`), signed URL minting, moderated publish to `media-public`.

### PR #4 hardening

- Identity claim approvals restricted to media photographer / moderator; `photographer_id` must match `media_assets.photographer_id`.
- Footage candidate inserts are trusted-only; surfers cannot promote `pending_auth`.
- Raw `beachhero_connection_ledger` SELECT limited to participants/moderators; public totals via `beachhero_public_rankings`. Client INSERT/UPDATE/DELETE (including moderators) are revoked; writes only via the HERO-17 security-definer award trigger on audited claim transitions. Manual moderator ledger adjustments beyond claim revoke/dispute are a follow-up (not in HERO-18).
- Referral token rows are owner/moderator-only; clients resolve via `resolve_referral_token`.
- Approved `media-public` Storage objects: moderator mutate/delete only (no photographer overwrite).
- Approved `media_assets` provenance (`beach_id`, capture dates, storage path/bucket, drop, type, visibility) is immutable without trusted re-review.
- Raw `profiles` are own/moderator-only; guests use `profiles_public` (no `matching_opt_in` / password UX flags).
- `surfhero_public_rankings` uses `security_invoker=false` so eligible non-photographer surfers remain visible.
- HERO-15: `media_public_gallery` projects display fields only (no photographer IDs or Storage paths). `footage_inbox` is status-only. Bytes stream through app proxies that re-check auth every request. `resolve_public_gallery_storage` / `resolve_footage_preview_media` are **service_role only** — authenticated clients cannot fetch raw paths (including for their own authorized previews). Public takedown renames the `media-public` object to `<path>.revoked-<uuid>` (hard DELETE blocked by Storage `protect_delete`); orphans are retained until cleanup. UPDATE reapproval / path rebind back to public gallery requires a live Storage object at `storage_path` (upload/re-key first). `submit_media_report` lets authenticated viewers of visible media file reports.
- HERO-16 path privacy: `media_assets` SELECT is photographer-owner / moderator only (no public or authorized-surfer table rows). Guests use `media_public_gallery`; surfers use `footage_inbox` + `/api/footage/.../content`. `footage_candidate_share_allowed` is **service_role / definer-internal only** (not client-executable); inbox inlines live consent checks.

### HERO-17 identity claims

Authenticated clients read claim rows and their audit events only as participants or moderators. Direct claim and audit INSERT/UPDATE/DELETE privileges are revoked for every client, including moderators. Two authenticated RPCs own the application write path:

- `request_identity_claim(p_candidate_id uuid, p_surfer_message text default null) → uuid`: the surfer requests a claim for their photographer-authorized candidate. It requires live matching consent, a non-cancelled consented discovery request, a ready Surf Drop, ready non-rejected media, and matching candidate/media/drop ownership and beach provenance. Capture-window overlap establishes discovery eligibility only. The RPC returns the oldest existing claim for that surfer/media pair regardless of its status; concurrent duplicate requests cannot create more claims or audit events. Existing legacy duplicates remain intact.
- `transition_identity_claim(p_claim_id uuid, p_action text, p_note text default null, p_verification_method text default null) → uuid`: the photographer may `approve`/`reject` a requested claim; either participant may `revoke` requested/approved/rejected/disputed claims; the surfer may `dispute` approved/rejected claims; an unrelated moderator may `resolve_approved`/`resolve_rejected` a disputed claim. The existing `resolved` status means terminal **Revoked**. Moderator resolution returns to approved/rejected and can be disputed again. Every transition requires a private explanation of 1–2000 characters.

Approval also requires `recognized_details` or `direct_confirmation` and a private explanation of the independent evidence. Time overlap, referral attribution, sharing authorization, and the surfer's request never establish identity or award points. The original candidate, live consent, and eligible media are rechecked under row locks for every approval. A surfer cannot verify their own claim, and a moderator who participates in the claim cannot resolve it. Claim participants, media, candidate, and creation timestamp are immutable.

Claims store current `verification_method`, `verified_by`, and `verified_at` only while approved. `photographer_note` holds the latest private transition explanation; the immutable client-facing `identity_claim_events` history retains each actor, action, before/after status, explanation, verification method, and timestamp. System migration events have a null actor. Neither these notes nor identity/audit fields are added to public views.

The migration revokes legacy approvals that lack the new evidence fields, preserves their original notes, adds `legacy_approval_revoked` audit events, and reverses their ledger credit. Legacy revoked claims remain terminal and need separate reviewed remediation if they should be reopened. New requests do not silently recreate them. Existing requested/rejected/disputed claims follow the new RPC workflow; legacy claims without a valid original candidate cannot be approved.

## Scoring rules encoded

**SurfHero (HERO-14):** only `surf_sessions` with `status = eligible`, `purpose = surf_hours`, and server `eligible_minutes > 0` contribute to `surfhero_monthly_standings`. Triggers refresh standings on eligibility/evidence changes under transaction advisory locks per beach+month (sorted lock order). Minutes are split across beach-local calendar months by interval overlap (DST/midnight-safe). Competition rank uses `eligible_minutes` only (ties share a place); public `sort_key` preserves `earliest_reviewed_at ASC`, then `surfer_id ASC` order without exposing those fields. Public clients read `surfhero_public_rankings` / `_archives` / `_winners` / `_month_closures` only (no `surfer_id`, `closed_by`, notes, session times, or review timestamps). Manual `close_surfhero_month` freezes an ended beach-local month into an immutable archive; late corrections update live standings only. Discovery requests never write standings.

**BeachHero (HERO-17 ledger + HERO-18 rankings):** an independently verified `identity_claims.status = approved` transition awards at most one ledger point per unique surfer×photographer×beach×capture day (partial unique index). The authenticated `transition_identity_claim` RPC takes a transaction advisory lock on that connection **before** claim row locks, then the award trigger reconciles from live qualifying approved claims: exactly one active point remains when at least one such claim exists (ledger `claim_id` retargeted; audit `id` / `created_at` preserved), otherwise every active row for the connection is reversed. Concurrent sibling revoke/dispute/re-approve through that RPC cannot leave an orphan active point or deadlock on ledger FK retargets. Privileged writers that `UPDATE identity_claims` directly (bypassing the RPC) can still deadlock under concurrent sibling status changes—use the RPC. Requests, referrals, matching, and sharing alone never award credit. Authenticated/anon clients (including moderators) cannot raw-write `beachhero_connection_ledger`; table write grants and `beachhero_ledger_moderator_write` are removed so dual-role photographer-moderators cannot forge points. A dedicated moderator ledger-correction RPC beyond claim transitions is deferred.

**BeachHero monthly rankings (HERO-18):** public standings aggregate **active** ledger rows by photographer and the calendar month of `capture_local_date` (`date_trunc('month', capture_local_date)::date`). That month boundary matches the unique scoring key’s date dimension (capture dates are already beach-local calendar dates; the global board does not re-zone them). Competition rank uses `connection_points` only (ties share a place); public `sort_key` preserves `earliest_awarded_at ASC` (min active ledger `created_at`), then `photographer_id ASC`, without exposing those fields. Public clients read `beachhero_public_rankings` / `_archives` / `_winners` / `_month_closures` only (no photographer/surfer ids, beaches, capture dates per connection, claim ids, `closed_by`, or notes). Photographers read own beach/date/status rows via `beachhero_own_connection_points` (security_invoker + ledger RLS). Manual `close_beachhero_month` freezes an ended calendar month (UTC end gate) into an immutable archive; late reversals update live totals only. Display names use the same opt-in / “BeachHero member” fallback as SurfHero.

## Security notes for later issues

- HERO-6: OTP UI + optional password via Auth API.
- HERO-9: photographer uploads go to `media-private` first; capture times are beach-local form input (not EXIF proof); public gallery requires moderator approval.
- HERO-16 matching: `match_footage_search_request` is **service_role only**. It matches consented `media_discovery` requests (`matching_opt_in`, `consent_at`, status submitted/searching) to ready Surf Drop capture windows with half-open UTC overlap, and inserts only `pending_auth` / `beach_time_overlap` candidates. Photographers authorize via opaque `authorize_footage_candidate` / `footage_share_queue` (no raw `surfer_id` / search IDs). `withdrawn` is terminal for photographer reauth; live consent is required for pending→visible and for inbox/delivery preview. Cancellation / opt-out / media removal / drop removal / beach-time provenance edits withdraw related candidates (including previously authorized previews). Authorized surfers never SELECT `media_assets` Storage paths; `footage_candidate_share_allowed` is not client-callable.
- HERO-24: resolve referral by hashing presented token server-side; prefill only. Surfer cancel/opt-out withdrawals use a `beachhero.withdrawing_candidate` session flag so security-definer reconcile can set `withdrawn` under an end-user JWT.

## Acceptance (HERO-5)

- [x] Idempotent SQL migrations for schema, RLS, storage
- [x] Seed fixtures for public beaches
- [x] Documented schema + env guidance
- [x] Offline validation script
- [x] SQL contract tests for constraints/RLS flags
- [x] Runtime RLS role matrix (`supabase/tests/rls_access.sql`) against local Supabase (`db reset`)
- [x] Security-definer helpers to avoid RLS recursion on media ↔ candidates / profiles
- [x] Privilege-escalation negatives (`supabase/tests/rls_security_negatives.sql`)
- [x] Follow-up regressions (`supabase/tests/rls_followup_regressions.sql`)
- [x] CI executes local migrations + RLS SQL suites (not text-only)

Migrations (repeatable via `supabase db reset`):

1. `20261101172000_init_schema.sql` — tables, constraints, scoring trigger, gallery view
2. `20261101172100_rls_policies.sql` — RLS + role helpers
3. `20261101172200_storage_buckets.sql` — `media-public` / `media-private` / `avatars`
4. `20261101172300_fix_rls_recursion.sql` — break recursive policy joins
5. `20261101172400_security_hardening.sql` — PR #4 security review fixes
6. `20261101172500_followup_review_fixes.sql` — approved media locks, profile privacy, SurfHero visibility
7. `20261101172600_display_name_opt_in.sql` — no email-derived display names
8. `20261101172700_media_upload_declared_size.sql` — declared size/type for finalize verification
9. `20261101172800_media_finalize_enforcement.sql` — DB finalize RPC + block client ready bypasses
10. `20261101172900_surf_drop_capture_lock.sql` — lock Surf Drop capture provenance when linked media is public/approved
11. `20261101173000_media_ready_provenance_lock.sql` — freeze ready/public media capture linkage; uploading-only owner deletes
12. `20261101173100_surf_drop_capture_lock_sticky.sql` — sticky `capture_locked_at` so public→private cannot unlock capture windows
13. `20261101173200_surf_session_manual_logging.sql` — beach-local date guard, session audit trail, discovery→hours link RPC
14. `20261101173300_discovery_surf_session_link_integrity.sql` — same-surfer/beach/date link guard, concurrent-safe attach/link RPCs
15. `20261101173400_discovery_link_lifetime_integrity.sql` — post-link beach/date consistency, draft-delete clear, transactional discovery create/correct
16. `20261101173500_surf_session_confirmation_eligibility.sql` — Did you surf? confirmation, moderator eligibility RPCs, server-side eligible minutes
17. `20261101173600_surf_session_confirmation_freshness_review_gate.sql` — invalidate stale Yes on evidence edits; eligibility only via review RPC; eligible minutes must match duration
18. `20261101173700_surf_session_reconfirm_after_mod_correct.sql` — moderator corrections clear Yes; eligible cannot change times; dual-role owners can confirm
19. `20261101173800_surf_session_no_self_review.sql` — moderators cannot review their own surf sessions
20. `20261101173900_surfhero_monthly_rankings.sql` — beach-local month aggregation, archives, public ranking views
21. `20261101215500_surfhero_rankings_security_hardening.sql` — closure privacy view, advisory-locked refresh, revoke internal RPCs, public sort_key
22. `20261102124000_media_galleries_and_footage_inbox.sql` — public gallery attribution view, surfer inbox view, report RPC
23. `20261102143000_hero15_gallery_privacy_revocation.sql` — minimize public/inbox projections, preview resolver, public Storage takedown rename
24. `20261102150000_moderation_report_atomic_triage.sql` — atomic audited report triage (HERO-19)
25. `20261102160000_hero15_server_only_storage_resolvers.sql` — revoke client EXECUTE on path resolvers; block reapproval without live Storage object
26. `20261102170000_hero16_privacy_safe_historical_matching.sql` — consented beach/time matcher + withdrawal reconciliation (service_role only)
27. `20261102180000_hero16_candidate_privacy_reconcile.sql` — terminal withdrawn, opaque photographer authorize, provenance reconcile on beach/time/drop edits
28. `20261102190000_hero16_media_path_and_consent_oracle.sql` — deny surfer/anon `media_assets` path SELECT; revoke client EXECUTE on consent oracle; inbox inlines consent
29. `20261103100000_hero24_referral_resolve_service_role.sql` — invite resolve returns token id; grant service_role for server-side public invite landings
30. `20261103100100_hero24_trusted_candidate_withdrawal.sql` — session-flagged trusted withdraw helpers so surfer cancel/opt-out reconcile works under JWT
31. `20261103110000_hero17_independent_identity_claims.sql` — authenticated claim RPCs, independent evidence, private audit trail, immutable provenance, legacy approval revocation, and dispute/revocation credit reversal
32. `20261103200000_beachhero_monthly_rankings.sql` — capture-local month public rankings, winner archives, own-points view, moderator month-close

</details>
