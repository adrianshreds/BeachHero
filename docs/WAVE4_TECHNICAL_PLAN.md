# Wave 4 technical planning notes

> **SUPERSEDED HISTORICAL PLAN — not the active work ledger.** The original HERO-17 identity verification and HERO-18 claim-scoring dependency chain is retired. Do not follow the archived “finish claim flow first” instruction. Existing base/PR numbers, proposals and observations below are preserved as historical evidence, not current status or acceptance.

Current direction is capture/upload → moderated beach/time public discovery, with optional separately authorized private preview. Matching/consent and private access controls remain; overlap does not establish identity or grant bytes. SurfHero eligible-hours ranking, media credit/ownership, copyright reports and takedown are independent. Shakas are proposed recognition only, not implemented or point scoring.

Use [PRODUCT.md](./PRODUCT.md), [WEB_MVP_UX.md](./WEB_MVP_UX.md), [TESTING.md](./TESTING.md) and the foreground coordinator's explicit stage release. Local retirement source is authored/reviewed, DB migration unexecuted, candidate unmerged/undeployed; runtime/CI/alias migration and backend access/takedown holds remain. No new execution authority or repair budget follows from this archive.

<details>
<summary>Original Wave 4 plan — historical, including superseded claim/scoring proposals</summary>

**Base:** `main` @ `8e6fd6757600c829b16a833c3f09a12fe83eefba` (HERO-14 merged)  
**Dependency order:** HERO-15 → HERO-16 → HERO-24 → HERO-17 → HERO-18  
**Rule:** Do not implement matching/referral/claims scoring on unreviewed HERO-15 foundations.

## Open Wave 4 PRs (autonomous session)

| Issue / task | PR | Notes |
| --- | --- | --- |
| HERO-15 galleries + inbox | [#14](https://github.com/adrianshreds/BeachHero/pull/14) | Security-sensitive; human review before merge |
| Website accuracy / proxy | [#15](https://github.com/adrianshreds/BeachHero/pull/15) | Independent presentation/reliability |
| QA helpers / TESTING.md | [#16](https://github.com/adrianshreds/BeachHero/pull/16) | Independent |
| HERO-19 report triage (partial) | [#17](https://github.com/adrianshreds/BeachHero/pull/17) | Independent of gallery delivery; Wave 5 issue started early for groundwork only |

## HERO-16 — privacy-safe footage candidates (design only)

### Existing building blocks (already on `main`)

- `footage_search_requests` (media_discovery; not SurfHero hours)
- `surf_sessions` with confirmation + moderator eligibility
- `surf_drops` capture windows (`capture_start_at` / `capture_end_at`)
- `footage_candidates` with `pending_auth` | `visible_to_surfer` | `withdrawn`
- Inserts are trusted-only (matching job / moderator); surfers cannot self-promote
- Private bytes stay in `media-private`; surfers get access only after authorization + server signed URLs

### Proposed matching rules (draft)

1. **Consent gate:** surfer must have matching opt-in / discovery consent recorded before candidates are created.
2. **Inputs:** consented discovery request *or* eligible/confirmed historical session (product choice: which statuses qualify — open decision).
3. **Overlap:** beach_id equality + broad time-window overlap against photographer Surf Drop capture range (and/or media `capture_local_date` bounds). Never use live GPS.
4. **Output:** insert `footage_candidates` as `pending_auth` by default; photographers authorize to `visible_to_surfer`.
5. **Non-goals:** no public candidate lists, no auto identity, no SurfHero minutes from discovery, no unlocking entire private libraries from a referral token alone.

### Security / privacy risks

| Risk | Mitigation |
| --- | --- |
| Enumerating other surfers’ visits via candidate side channels | Service-role job only; no photographer SELECT of discovery approx times; surfer inbox scoped to self |
| Over-broad overlap flooding inbox | Cap candidates per request; require drop ownership; pending_auth without thumbnails |
| Stale candidates after visit/media changes | Triggers or job to withdraw when media removed, drop deleted, or opt-out |
| Referral token abuse | Hash-only storage, expiry, revoke; scoped beach/drop (HERO-24) |
| Confusing candidate with verified identity | UI labels + HERO-17 separate claim verification |

### Acceptance tests to write later

- Positive: consented request overlapping owned drop → `pending_auth` candidate for that surfer only
- Negative: no consent → no candidates
- Negative: photographer cannot list other surfers’ discovery timestamps
- Negative: anon cannot read `footage_candidates`
- Boundary: edge overlap at capture_start/end inclusive/exclusive documented
- Withdraw path: media moderation removed → candidate withdrawn / preview denied
- Ranking isolation: discovery never writes `surfhero_monthly_standings`

### Product decisions needed before coding HERO-16

1. Do eligible SurfHero sessions participate in matching, or only media_discovery requests?
2. Default authorization: always `pending_auth`, or auto-`visible_to_surfer` for public media only?
3. Retention: how long pending candidates live; what happens on opt-out / account deletion?

**Do not start the matching engine until HERO-15 is reviewed and merged.**

## HERO-24 / HERO-17 / HERO-18 (blocked)

- **HERO-24:** referral onboarding end-to-end; depends on galleries/inbox UX and token resolve helpers already in schema.
- **HERO-17:** “That’s me” independent verification; depends on authorized candidates + photographer claim inbox.
- **HERO-18:** BeachHero unique connection scoring; depends on approved claims; ledger already exists — finish claim flow first.

## HERO-19 remaining after PR #17

- Media takedown that invalidates gallery/signed access (after HERO-15)
- Rate limits / spam thresholds for uploads and reports
- Consent revocation + data export/deletion policy (needs product/legal input)
- Claim disputes UI
- Minor / sensitive-activity safeguards beyond current bans

</details>
