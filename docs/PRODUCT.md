# BeachHero MVP (Web First)

BeachHero connects local surfers and surf photographers in a **Next.js web app first**. Native iOS/Android geofencing is canceled (HERO-43). Session/hour tracking and SurfHero rankings are removed from the MVP (HERO-44). Historical data is retained separately from the launch experience; no data export/deletion or database cutoff is performed by this app wave. Browsing published media requires no session. Capture beach and beach-local date are required and entered manually; exact capture time is optional and, when omitted, stays unknown (never filled from midnight, "now" or upload time). Capture facts are distinct from upload time. New video selection is limited to 20 seconds inclusive and 50 MiB; authoritative byte verification remains blocked as documented in [HERO43_MANUAL_VIDEO.md](./HERO43_MANUAL_VIDEO.md).

- One normal account (HERO-45, approved): anyone signed in with an email code can browse and upload/manage **their own** media; there is no personal surfer/photographer role choice. Ownership is enforced per media owner, not by role. Moderator remains a separate privileged role that is never self-assigned. Optional private footage discovery and referral sharing keep their existing role gates; this decision does not expand them.
- Session logging, hour confirmation/review and SurfHero rankings are unavailable; stale app actions return a refusal before data access. See [HERO44_SESSION_RETIREMENT.md](./HERO44_SESSION_RETIREMENT.md).
- Owners upload media / **Surf Drops** with required beach and beach-local capture date and optional exact time (Surf Drops keep their capture windows). Uploads are private by default; only the owner's explicit publication makes footage public ([OWNER_PUBLICATION.md](./OWNER_PUBLICATION.md)). Public media supports beach/date discovery while preserving photographer credit.
- Visitors browse published public media by beach and date without signing in; the viewer keeps the beach/date context when returning to results. Signed-in users can report public media; moderators triage reports grouped per target ([MODERATION_MIDDLE_GROUND.md](./MODERATION_MIDDLE_GROUND.md)). A report alone never removes or unpublishes footage; only a verified policy violation justifies moderator takedown ([REPORT_ELIGIBILITY.md](./REPORT_ELIGIBILITY.md)). Upload, report and viewer flows must be accessible. Optional private **Your Footage** previews require explicit photographer authorization and live consent; overlap and referral links do not grant access or establish identity.
- Identity claim creation, photographer identity verification, identity disputes and claim-derived BeachHero points/rankings are retired. No replacement scoring is specified. Shakas are proposed product recognition only, not implemented or point awards.

Never expose live attendance, private GPS histories, private match candidates, or unverified identities.

## Retirement status and remaining gates

The isolated local candidate contains authored and independently source-reviewed app/SQL containment and UI/navigation removal, including corrected no-data tests and removal of the photographer ranking tab. This copy/docs extension still needs independent exact-candidate review. **The retirement DB migration has not been executed; this candidate is not merged or deployed.** Direct-access denial, historical preservation, concurrency/cutoff, native HTTP/browser and final acceptance remain unverified.

Backend access/revocation and takedown holds remain, including the unmet five-second private revocation goal. Historical data/schema are retained pending separately authorized retention/export/erasure work. Copyright complaints, media ownership/credit, reports/takedowns, JWT/Auth claims remain independent. SurfHero app retirement does not fence legacy direct DB/RPC access; that requires a separate gate. CI and package aliases still register legacy success tests: migration to retirement negatives is source-wired; CI/runtime acceptance pending. See [TESTING.md](./TESTING.md).

HERO-45 (single normal account, required beach/date with optional time, anonymous beach/date browse, grouped moderation, accessible upload/report/viewer, explicit owner publication) is an approved requirement with a source-integrated local candidate only. Its migrations, DB/Storage/Auth behavior, browser/HTTP runtime, CI and independent review are unverified; it is not merged, deployed or launch-accepted. Its offline auth, CI-coverage and upload retry/unknown-outcome regression suites are source-wired into CI; CI/runtime acceptance pending. Owner media removal (beyond withdrawing a publication), backend verified-violation takedown and authoritative video byte verification remain unimplemented/runtime-unverified.

## Source of truth

- Project: https://linear.app/achxvesprojects/project/beachhero-a4e0bfe8c8ce
- Requirements: https://linear.app/achxvesprojects/document/beachhero-mvp-requirements-web-first-1f66498fbeba
- Web UX contract: [`docs/WEB_MVP_UX.md`](./WEB_MVP_UX.md) (HERO-4)
- Build order: https://linear.app/achxvesprojects/document/start-here-beachhero-web-app-first-a60dd595a40e
