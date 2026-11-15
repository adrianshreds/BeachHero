# BeachHero Web MVP — UX Specification (HERO-4)

HERO-43: geofencing is canceled. HERO-44 supersedes manual session entry: session/hour tracking and SurfHero rankings are removed from the MVP. Historical records remain untouched; see [HERO44_SESSION_RETIREMENT.md](./HERO44_SESSION_RETIREMENT.md). No session is required to browse published media. Capture metadata is manual and distinct from upload time: beach and beach-local date are required, exact time is optional and stays unknown when omitted. Videos are limited to 20 seconds inclusive and 50 MiB; the client preflight is implemented, but authoritative byte verification remains an open gate. See [HERO43_MANUAL_VIDEO.md](./HERO43_MANUAL_VIDEO.md).

## Current active UX contract — identity retirement supersedes original flows

The current journey is **capture/upload → explicit owner publication → beach/date public discovery**, with optional separately authorized private previews. Identity claim requests, photographer identity review, identity disputes and claim-derived BeachHero points/rankings are no longer product goals. Media credit/ownership, copyright reports/takedown, JWT/Auth claims remain independent; session/hour tracking and SurfHero are retired from the MVP. Shakas are proposed recognition only, not implemented or a replacement scoring system.

Implementation/verification limits live in [PRODUCT.md](./PRODUCT.md#retirement-status-and-remaining-gates); required tests and pending CI/alias migration live in [TESTING.md](./TESTING.md). This contract does not certify a DB cutoff, deployed feature, private-access revocation or takedown completion.

### Roles and access

| Role | Active responsibilities |
| --- | --- |
| Visitor (anonymous) | Beach/date browse of published media, public viewer, sign-in |
| Signed-in account (HERO-45 single normal account) | Capture metadata, uploads, own media library and explicit publication/withdrawal of **owned** media; reporting public media; account security |
| Legacy surfer role (existing gate, not expanded) | Optional consented footage search, authorized Your Footage, privacy controls |
| Legacy photographer role (existing gate, not expanded) | Referral links/QR and explicit private sharing on owned media |
| Moderator (separate privileged role, never self-assigned) | Grouped report triage and separately authorized media moderation/takedown; no identity-dispute workflow |

HERO-45 approves one normal account with no personal surfer/photographer choice; this supersedes the earlier "single account type was not approved" wording. Own-media access is enforced by ownership (owner ID / Storage folder), not by role. Moderator privilege stays separate. Email one-time codes remain the default; optional password belongs in shared account security. Preserve existing role/proxy/layout gates on deep links.

### Screen and route disposition

| Surface | Routes / disposition |
| --- | --- |
| Public discovery | `/beaches` beach + capture-date search, `/beaches/[slug]` published gallery (optional `captureDate`), `/beaches/[slug]/media/[id]` viewer/report form returning to the same beach/date; beach-local capture context distinct from upload date |
| Retired SurfHero ranking | `/rankings` and `/rankings/surfhero` show unavailable without ranking queries |
| Retired photographer ranking | `/rankings/beachhero` unavailable page, no standings, own points, tab or footer promotion |
| Auth/onboarding | `/sign-in`, `/sign-in/verify`, `/onboarding/role` (display name only; no role choice), optional `/onboarding/find-footage/*`, `/invite/[token]` prefill only |
| Surfer | `/app`, `/app/footage`, `/app/footage/[candidateId]`; session list/new/detail pages show unavailable without private history reads |
| Studio (any signed-in account, own media) | `/studio`, upload/bulk, drops/detail and media library routes; drop share routes keep the photographer/moderator gate |
| Account/privacy | Shared `/settings/security` page (`/settings` is a namespace, not an implemented root page); surfer-specific privacy/matching is separately scoped, not certified by retirement |
| Moderation | `/mod`, reports list grouped per target / detail with sibling reports; session review pages show unavailable; remaining media lifecycle work stays held |
| Retired identity routes | `/app/claims`, `/studio/claims`, `/mod/disputes` and their `[id]` pages invoke no-data `notFound()`; no historical ID reads or review/mutation forms |

Original screen IDs P-05, S-07, H-07/H-08 and M-04 identify retired surfaces, not future backlog. S-06 is preview detail only. Notification/studio-settings proposals in the historical inventory are not certified implementations.

### Navigation and responsive behavior

- Public header retains Beaches, Photographers and sign-in/account destinations.
- App shell (legacy surfer gate): Home · Your Footage. Home retains browsing, optional discovery and account security; no personal role choice is offered.
- Studio shell: Dashboard · Upload · Bulk · Drops · Media. Share tools remain in the appropriate Drop context.
- Moderator home retains Reports; no identity-dispute entry.
- Existing real anchors, focus/current-page semantics and horizontally scrollable mobile shell navigation remain. No redesign or replacement hamburger/bottom bar is required by this retirement.

### Journeys

1. **Public discovery:** an account owner records beach + beach-local capture date (exact time optional; unknown stays unknown) and uploads privately; footage becomes public only by the owner's explicit publication ([OWNER_PUBLICATION.md](./OWNER_PUBLICATION.md)). An anonymous visitor searches by beach and date, opens the viewer and returns to the same beach/date results. Public media access never establishes a depicted person's identity.
2. **Optional private discovery:** signed-in surfer consents to a media-discovery search with beach/date/time. A referral token only prefills scope; overlap only identifies a potential candidate. Photographer authorization and live consent are required before private preview. Pending/withdrawn/foreign/failed states show honest denial/empty guidance, not private thumbnails. There is no That's-me step afterward.
3. **Owner upload:** sign in → Studio → Surf Drop/upload/bulk → required beach/date, optional time → explicit publication to the public gallery and/or separately authorized private share; referral link/QR does not unlock a private library. No identity review or point award follows.
4. **Retired sessions:** no session logging, hour confirmation/review or SurfHero rankings in the MVP. Old page URLs show unavailable and all six app actions refuse before input/Auth/DB access.
5. **Moderation:** signed-in users report public media (required reason); moderators triage reports grouped per target ([MODERATION_MIDDLE_GROUND.md](./MODERATION_MIDDLE_GROUND.md)). A report alone never removes or unpublishes footage; only a verified policy violation justifies moderator takedown; copyright complaints and media takedown/appeal/retention work are not identity disputes and are not removed. Preserve auditability and existing access restrictions.

```text
Owner capture/upload --explicit owner publication--> public beach gallery --> anonymous discovery
          |                                          (beach + capture date)
          +--explicit authorization + live consent--> private preview
Reports --grouped moderator triage--> verified violation only --> separately gated takedown work
```

### Permissions and statuses

| Data | Current boundary |
| --- | --- |
| Published public media (owner-published or legacy approved) | Public safe projections/byte route; unpublished/private originals never included |
| Own media (signed-in account) | Owner-only upload/manage/publish/withdraw, enforced by ownership; no cross-account access |
| Private candidates/previews | Surfer's own inbox, explicit authorization plus live consent; no new moderator identity-dispute access |
| Private originals | Photographer-owner/trusted server boundaries, not raw paths for surfers |
| Discovery beach/time | Private to the surfer; photographer authorization queue must remain opaque, not disclose session history |
| Historical sessions | No app page fetch/write; legacy direct DB/RPC containment and history separation remain separate gates |
| Reports | Authenticated allowed submission/authorized moderator triage; no permission expansion |
| Historical identity/score records | No active product UI/read API; intended DB fence is unexecuted, not an installed-ACL assertion |
| Live attendance/GPS trails | Never available on the web MVP |

Active candidate authorization states remain `pending_auth`, `visible_to_surfer`, `withdrawn`; retained legacy `claimed` is not a new identity action. Legacy claim enum/status values and tables remain historical schema, not application transitions. Historical sessions retain their enums and data; app session actions are retired. Discovery records remain separate and active. Preserve consent withdrawal, private access denial, offline/retry truthfulness and expired-invite guidance.

### Current mapping and historical acceptance

HERO-15/16/24 preserve galleries, consented discovery and media authorization; HERO-44 supersedes HERO-13/12/14 active sessions/SurfHero goals without deleting their historical data. HERO-17 identity workflow and HERO-18 claim-based competition are retired, not prerequisites to finish. HERO-19 copyright/report/takedown safeguards remain. HERO-20/21/22 verification/pilot gates and HERO-23 approved design remain separate. Historical completion checkboxes below record the original HERO-4 document, not current acceptance or task release. The coordinator owns current tracker reconciliation.

<details>
<summary>Original HERO-4 / HERO-7 UX record — superseded historical requirements and completion evidence</summary>

Everything below is retained history, including former claims, points, dispute permissions, proposed routes and early shell status. It is not an active roadmap or an authorization rule; use the current contract above. Earlier acceptance checkboxes are not erased or re-certified.

**Status:** Implementation contract for Next.js web MVP  
**Linear:** [HERO-4](https://linear.app/achxvesprojects/issue/HERO-4/next-specify-beachhero-web-mvp-surfer-photographer-and-moderator)  
**Roadmap:** [START HERE — Web App First](https://linear.app/achxvesprojects/document/start-here-beachhero-web-app-first-a60dd595a40e)  
**Requirements:** [MVP Requirements (Web First)](https://linear.app/achxvesprojects/document/beachhero-mvp-requirements-web-first-1f66498fbeba)

This document is the functional UX contract **independent of final Figma**. Provisional styling only until [HERO-23](https://linear.app/achxvesprojects/issue/HERO-23/later-integrate-user-approved-figma-uiux-redesign). Native Expo / GPS ([HERO-3](https://linear.app/achxvesprojects/issue/HERO-3/later-validate-expo-geofencing-when-real-iosandroid-devices-are), [HERO-11](https://linear.app/achxvesprojects/issue/HERO-11/later-implement-opt-in-native-beach-geofencing-after-device-testing)) is **out of scope** for this web MVP.

---

## 1. Scope layers

| Layer | Meaning | Examples |
| --- | --- | --- |
| **Prototype (done)** | Public shell on `main` | `/`, `/beaches`, `/beaches/[slug]`, `/photographers` placeholder |
| **Web MVP (this contract)** | Signed-in surfer/photographer/moderator flows in the browser | Email-code auth, manual sessions, uploads, galleries, claims, rankings |
| **Final visual** | Approved Figma | HERO-23 — does not block functional builds |
| **Future native** | Device geofencing | Deferred; same Supabase session model later with `source=native_geofence` |

**Hard bans (all layers):** no live attendance map, no real-time person-at-beach view, no global GPS trail, no unverified identity as fact, no private media in public routes, no auto SurfHero credit from “find footage” alone.

---

## 2. Roles & access

| Role | How obtained | Primary jobs |
| --- | --- | --- |
| **Visitor** (anonymous) | Default | Public beaches, public galleries, rankings (public fields only), sign-in entry |
| **Surfer** | Auth + role | Manual sessions, Your Footage, claims, SurfHero view, settings |
| **Photographer** | Auth + role (may hold both) | Dashboard, uploads, Surf Drops, referral links, claim review, BeachHero rankings |
| **Moderator** | Elevated server role | Reports, disputes, eligibility corrections, takedowns |

A user may be surfer and photographer. Role switch is available in account settings / header account menu after onboarding.

---

## 3. Screen inventory

### 3.1 Public / shared

| ID | Screen | Route (proposed) | Auth |
| --- | --- | --- | --- |
| P-01 | Home / product landing | `/` | Public |
| P-02 | Beach directory | `/beaches` | Public |
| P-03 | Beach detail + public gallery | `/beaches/[slug]` | Public (gallery = approved public media only) |
| P-04 | SurfHero leaderboard (beach/month) | `/beaches/[slug]/surfhero` or `/rankings/surfhero` | Public safe fields |
| P-05 | BeachHero photographer leaderboard | `/rankings/beachhero` | Public safe fields |
| P-06 | Sign in — email | `/sign-in` | Public |
| P-07 | Sign in — enter code | `/sign-in/verify` | Public |
| P-08 | Legal / privacy summary | `/privacy` | Public |
| P-09 | Referral landing (prefill) | `/invite/[token]` | Public → continues to sign-in |

### 3.2 Onboarding

| ID | Screen | Route | Auth |
| --- | --- | --- | --- |
| O-01 | Choose primary role | `/onboarding/role` | Signed in |
| O-02 | Photographer capture prompt | `/onboarding/find-footage` | Surfer |
| O-03 | Find footage — beach | `/onboarding/find-footage/beach` | Surfer |
| O-04 | Find footage — date & time | `/onboarding/find-footage/when` | Surfer |
| O-05 | Find footage — consent & confirm | `/onboarding/find-footage/confirm` | Surfer |
| O-06 | Find footage — results / pending | `/onboarding/find-footage/results` | Surfer |

Full referral build: [HERO-24](https://linear.app/achxvesprojects/issue/HERO-24/build-photographer-referral-onboarding-and-find-my-last-surf-footage). HERO-4 defines the screens; HERO-6 wires auth redirects into them.

### 3.3 Surfer

| ID | Screen | Route | Auth |
| --- | --- | --- | --- |
| S-01 | Surfer home / activity | `/app` | Surfer |
| S-02 | Log surf session | `/app/sessions/new` | Surfer |
| S-03 | Session detail / edit | `/app/sessions/[id]` | Surfer (owner) |
| S-04 | Session list | `/app/sessions` | Surfer |
| S-05 | Your Footage inbox | `/app/footage` | Surfer + matching opt-in |
| S-06 | Footage item + claim | `/app/footage/[candidateId]` | Surfer |
| S-07 | Claim status list | `/app/claims` | Surfer |
| S-08 | Privacy & matching | `/app/settings/privacy` | Surfer |
| S-09 | Surfer notification prefs | `/app/settings/notifications` | Surfer |

### 3.4 Photographer

| ID | Screen | Route | Auth |
| --- | --- | --- | --- |
| H-01 | Photographer dashboard | `/studio` | Photographer |
| H-02 | Upload single media | `/studio/upload` | Photographer |
| H-03 | Surf Drops list | `/studio/drops` | Photographer |
| H-04 | Surf Drop create/edit | `/studio/drops/[id]` | Photographer |
| H-05 | Bulk upload | `/studio/upload/bulk` | Photographer |
| H-06 | Media library | `/studio/media` | Photographer |
| H-07 | Claim inbox (That's me) | `/studio/claims` | Photographer |
| H-08 | Claim review detail | `/studio/claims/[id]` | Photographer |
| H-09 | Share / referral link & QR | `/studio/drops/[id]/share` | Photographer |
| H-10 | Photographer studio settings | `/studio/settings` | Photographer |

### 3.4a Shared account settings (role-neutral)

| ID | Screen | Route | Auth |
| --- | --- | --- | --- |
| A-01 | Settings hub | `/settings` | Signed in (any role) |
| A-02 | Account & security | `/settings/security` | Signed in (any role) |
| A-03 | Shared notification prefs | `/settings/notifications` | Signed in (any role) |

`/settings/security` hosts the dismissible **Add password (optional)** card and recovery controls so **photographer-only** accounts (no surfer role) can enroll a password without entering `/app`. Surfer-specific privacy/matching stays under `/app/settings/*`; photographer-specific studio prefs stay under `/studio/settings`.

Existing `/photographers` remains a **public marketing / entry** page that CTAs to `/sign-in` and `/studio`.

### 3.5 Moderator

| ID | Screen | Route | Auth |
| --- | --- | --- | --- |
| M-01 | Mod queue home | `/mod` | Moderator |
| M-02 | Reports | `/mod/reports` | Moderator |
| M-03 | Report detail | `/mod/reports/[id]` | Moderator |
| M-04 | Claim disputes | `/mod/disputes` | Moderator |
| M-05 | Session eligibility reviews | `/mod/sessions` | Moderator |
| M-06 | Media takedown | `/mod/media` | Moderator |

### 3.6 System / edge UI (overlays or dedicated)

| ID | State | Where shown |
| --- | --- | --- |
| E-01 | Loading | Route `loading.tsx` + inline skeletons |
| E-02 | Empty lists | Sessions, footage, claims, drops, mod queues |
| E-03 | Not found / unauthorized | `not-found`, 403-style page |
| E-04 | Offline / retry | Toast or banner |
| E-05 | OTP expired / incorrect / rate-limited | P-07 |
| E-06 | Email send failure / resend cooldown | P-06 / P-07 |
| E-07 | Referral expired / invalid | P-09 |
| E-08 | No shareable footage yet | O-06 / S-05 |
| E-09 | Duplicate session suggestion | S-02 / O-05 |
| E-10 | Optional password card dismissed | A-02 (persist dismiss) |
| E-11 | Password forgotten (if password set) | `/sign-in` → email code recovery path |
| E-12 | Private access denied | Footage detail |

---

## 4. Navigation

### 4.1 Public header (visitor)

`BeachHero` · Beaches · Rankings · Photographers · **Sign in**

### 4.2 Signed-in header

`BeachHero` · Beaches · Rankings · **App** (surfer) and/or **Studio** (photographer) · Account menu

Account menu: **Settings** (`/settings`) · Switch role (if both) · Sign out.

### 4.3 Surfer app nav (`/app/*`)

Primary: Home · Sessions · Your Footage · Claims · Privacy  
Secondary links: Beach directory, SurfHero for selected beach, shared **Account settings**.

### 4.4 Photographer studio nav (`/studio/*`)

Primary: Dashboard · Upload · Drops · Claims · Share tools · Studio settings  
Also link shared **Account settings** (`/settings`) for password/security. Emphasize laptop-friendly bulk upload on large breakpoints.

### 4.5 Moderator nav (`/mod/*`)

Primary: Queue · Reports · Disputes · Sessions · Media  
No public surf-attendance tools.

### 4.6 Mobile web

Collapse primary nav into accessible hamburger / bottom bar for `/app` and `/studio`. Keep critical CTAs (Log session, Upload) one tap from home.

---

## 5. Recommended Next.js App Router structure

Preserve existing public pages. Add authenticated areas under route groups.

```text
apps/web/src/app/
  (public)/
    page.tsx                         # P-01 (existing)
    beaches/…                        # P-02, P-03 (existing)
    rankings/surfhero/page.tsx
    rankings/beachhero/page.tsx
    photographers/page.tsx           # marketing entry (existing)
    privacy/page.tsx
    invite/[token]/page.tsx
  (auth)/
    sign-in/page.tsx
    sign-in/verify/page.tsx
  onboarding/
    role/page.tsx
    find-footage/…                   # O-02…O-06
  settings/                          # role-neutral account settings
    page.tsx                         # A-01
    security/page.tsx                # A-02 (optional password)
    notifications/page.tsx           # A-03
  app/                               # surfer shell + auth guard
    layout.tsx
    page.tsx
    sessions/…
    footage/…
    claims/…
    settings/                        # surfer-only privacy/matching prefs
      privacy/…
      notifications/…
  studio/                            # photographer shell + auth guard
    layout.tsx
    page.tsx
    upload/…
    drops/…
    media/…
    claims/…
    settings/                        # photographer studio prefs (not account security)
  mod/                               # moderator shell + role guard
    layout.tsx
    …
```

**Auth implementation:** Supabase Auth email OTP in [HERO-6](https://linear.app/achxvesprojects/issue/HERO-6/implement-email-code-sign-in-optional-password-and-surferphotographer). Middleware protects `/app`, `/studio`, `/mod`, `/onboarding`, `/settings`.

**Data:** Schema/RLS in [HERO-5](https://linear.app/achxvesprojects/issue/HERO-5/design-supabase-postgresql-schema-rls-and-private-media-policies). Until then, HERO-7 may use typed stubs that match this contract.

---

## 6. Journeys (step-by-step)

### 6.1 Email-code authentication (all roles)

```text
[P-06 Email] --send code--> [P-07 Enter code] --valid--> session
                              |--invalid/expired--> retry / resend (E-05/E-06)
                              |--rate limited--> wait message
```

1. User enters email (P-06). Copy: “We’ll email a one-time code. No password needed.”
2. System sends OTP. UI does **not** reveal whether the email already has an account.
3. User enters code (P-07). Success creates/continues Supabase session.
4. If new user → O-01 role selection. If returning → last role home (`/app` or `/studio`).
5. Optional password is **never** required here.
6. Later: **Settings → Account & Security** (`/settings/security`, A-02) shows a dismissible **Add password (optional)** card if no password — available to surfer-only, photographer-only, and dual-role accounts. Setting a password needs recent auth; email-code login remains available.
7. If a password exists: sign-in can offer “Email me a code” (default) or password; forgotten password uses email-code reset, not SMS.

**Issue ownership:** UX here; build in HERO-6.

### 6.2 Surfer — discovery → account → optional find footage → manual sessions → rankings

```text
Public beaches (P-02/P-03)
    → Sign in (P-06/P-07)
    → Role: Surfer (O-01)
    → Find footage? (O-02)
         |-- Not now --> Surfer home (S-01)
         |-- Yes --> Beach (O-03) → When (O-04) → Consent (O-05) → Results (O-06)
    → Log sessions (S-02) → Confirm hours (S-03)
    → SurfHero (P-04)
    → Your Footage (S-05) → That's me (S-06)
```

**Manual session logging (primary web path, HERO-13 / HERO-12):**

1. Choose beach, local date, start/end (or duration).
2. Label clearly: **Self-reported — not GPS verified**.
3. Overlap / duplicate checks (E-09).
4. States: `draft` → `submitted` → `eligible` | `needs_review` | `rejected` (moderator).
5. Eligible hours feed SurfHero only after server rules (HERO-14). No artificial hour cap on legitimate sessions.

**Find footage / referral (HERO-24):**

1. Entry: O-02 after signup **or** `/invite/[token]` (P-09) prefilling beach/date/photographer/drop.
2. Surfer confirms/edits beach, date, approx water time.
3. Consent: private search only; not identity proof; **not** auto SurfHero credit; beach/time not disclosed to photographers until an authorized claim.
4. Persist a private search request / session with **separate fields**: `source=self_reported` and `purpose=media_discovery` (do not encode purpose as a `source` value).
5. **Media discovery does not require SurfHero eligibility.** A new surfer may run find-footage before any eligible ranking session exists.
6. Show public gallery hits immediately. Show private **candidate previews** only when separately authorized/shared — a time overlap or referral link alone is **not** an access grant. Else E-08 pending/no-results.
7. “That’s me” → pending photographer verification (HERO-17). No auto attribution.

### 6.3 Photographer — studio → upload → share → claims → BeachHero ranking

```text
Sign in → Role Photographer (O-01)
  → Dashboard (H-01)
  → Upload single (H-02) or Bulk (H-05) or Surf Drop (H-03/H-04)
  → Set beach + capture window (≠ upload time) + public/private
  → Share link/QR (H-09)
  → Review claims (H-07/H-08) independently
  → BeachHero leaderboard (P-05)
```

1. Capture metadata: beach, local capture date/window, visibility, moderation state.
2. Public media appears on P-03 only when approved/public.
3. Referral token scopes prefill fields; expires; never unlocks unrelated private media.
4. Claim review: approve/reject with independent judgment; duplicates same surfer×beach×capture-day do not multi-score (HERO-18).

### 6.4 Surfer footage claim loop

```text
Opt-in matching + historical overlap context
  (media_discovery request and/or self-reported session —
   SurfHero eligibility NOT required to discover)
  → Authorized candidate appears in Your Footage (S-05)
  → Open item (S-06) → Request "That's me"
  → Photographer reviews (H-08)
  → Approved / rejected / disputed (M-04)
```

Matching is server-side (HERO-16). Time overlap ≠ identity and ≠ private media access. Viewing a private candidate requires an explicit authorization/share grant beyond beach/time match or invite token.

### 6.5 Moderator

```text
Mod home (M-01)
  → Reports (M-02/M-03): spam, abuse, takedown
  → Disputes (M-04): contested claims
  → Session reviews (M-05): suspicious hours / corrections
  → Media (M-06): remove public/private access as needed
```

Always preserve auditability; never expose private GPS (none on web) or other users’ private inbox contents in public tools.

---

## 7. Permissions & visibility table

| Data | Visitor | Surfer (owner) | Photographer (owner) | Other users | Moderator |
| --- | --- | --- | --- | --- | --- |
| Beach catalog | Read | Read | Read | Read | Read |
| Public gallery media | Read approved | Read approved | Read own + approved | Read approved | Read + takedown |
| Private original uploads | — | — | Owner | — | Limited audit |
| Authorized private candidate previews | — | Own inbox only, when explicitly shared/authorized | Owner context | — | Dispute only |
| Your Footage candidates | — | Own inbox only | — | — | Dispute only |
| Self-reported sessions | — | Own | — | — | Review queue |
| Media-discovery beach/time | — | Own | Not disclosed until claim path | — | Review if needed |
| Live attendance / GPS trail | **Never** | **Never** | **Never** | **Never** | **Never** |
| SurfHero public ranking | Safe aggregates | Safe aggregates | Safe aggregates | Safe aggregates | Full review tools |
| BeachHero points ledger | Public totals | — | Own detail | Public totals | Full ledger |
| Referral token payload | Prefill only | Confirm/edit | Create/revoke | — | Invalidate |
| Reports | Submit | Submit | Submit | Submit | Resolve |

---

## 8. Key object statuses (for HERO-5)

### Surf session / discovery request

`draft` → `submitted` → `eligible` | `needs_review` | `rejected` | `corrected` (ranking path)  
Discovery requests may remain `submitted` / `searching` / `completed` without becoming SurfHero-eligible.

**Separate fields (do not conflate):**

| Field | Values | Notes |
| --- | --- | --- |
| `source` | `self_reported` \| (future `native_geofence`) | How the beach/time evidence was collected |
| `purpose` | `surf_hours` \| `media_discovery` \| both via related records | Why it exists; `media_discovery` alone does **not** imply ranking eligibility |

Also: beach, local date, start/end, eligibility flags. Referral/find-footage creates `source=self_reported` + `purpose=media_discovery`.

### Media / Surf Drop

`uploading` → `processing` → `ready` → `public` | `private` → `removed`  
Capture window ≠ upload timestamp.

### Footage candidate

`pending_auth` | `visible_to_surfer` | `claimed` | `withdrawn`

### Claim (“That’s me”)

`requested` → `approved` | `rejected` | `disputed` → `resolved`

### Referral invite

`active` | `expired` | `revoked`

---

## 9. Edge-case matrix (must design for)

| Case | UX response |
| --- | --- |
| OTP wrong | Inline error; allow retry without leaking account existence |
| OTP expired | Prompt resend; new code invalidates old |
| Resend spam | Cooldown + rate-limit message |
| Sign-in mid-referral | After verify, return to invite confirm with prefills intact |
| Expired / invalid invite | Explain; allow manual beach/date entry |
| Duplicate session | Offer open existing vs adjust times |
| Wrong beach/time | Edit before confirm; after save, edit + optional mod review |
| No results | Honest pending/empty copy; revisit later CTA |
| Private media unauthorized | Show public hits only; never teaser private thumbnails |
| Dismissed password card | Persist dismiss; re-show in security settings list as quiet link |
| Password forgotten | Email-code path; optional password re-add in settings |
| Role missing | Force O-01 before `/app` or `/studio` |
| Photographer opens surfer URL | Soft switch or dual-role chooser |
| Offline | Banner + disable submit; keep form draft locally when safe |
| Account delete / matching opt-out | Settings privacy; removes candidates forward-looking |

---

## 10. Transition diagram (high level)

```text
                    ┌──────────── public site ────────────┐
                    │  /  /beaches  /rankings  /invite/*   │
                    └───────────────┬─────────────────────┘
                                    │ sign-in OTP
                                    ▼
                            ┌───────────────┐
                            │  onboarding   │
                            │  role + opt.  │
                            │ find-footage  │
                            └───────┬───────┘
                 ┌──────────────────┼──────────────────┐
                 ▼                  ▼                  ▼
           ┌─────────┐        ┌─────────┐        ┌─────────┐
           │  /app   │        │ /studio │        │  /mod   │
           │ surfer  │        │  photo  │        │  staff  │
           └────┬────┘        └────┬────┘        └─────────┘
                │                  │
                │  claims          │  verify
                └────────┬─────────┘
                         ▼
                  verified attribution
                  → BeachHero points
                  (eligible sessions → SurfHero)
```

---

## 11. Implementation mapping

| Spec area | Build issue |
| --- | --- |
| This UX contract | **HERO-4** (this doc) |
| Schema / RLS / storage | HERO-5 |
| Email OTP, optional password, roles | HERO-6 |
| Functional screens / nav shells | HERO-7 |
| Brand assets | HERO-8 |
| Uploads / Surf Drops | HERO-9, HERO-10 |
| Manual sessions + eligibility | HERO-13, HERO-12 |
| Rankings | HERO-14, HERO-18 |
| Galleries + Your Footage | HERO-15 |
| Matching | HERO-16 |
| Claims | HERO-17 |
| Moderation | HERO-19 |
| Find-footage end-to-end | **HERO-24** |
| Native GPS | HERO-3 / HERO-11 (deferred) |
| Figma polish | HERO-23 (later) |

---

## 12. Acceptance checklist (HERO-4)

- [x] Screen inventory for web MVP (public, onboarding, surfer, photographer, moderator, edges)
- [x] Step-by-step journeys including email-code auth and photographer referral
- [x] Next.js route structure preserving existing public pages
- [x] Navigation model (public / app / studio / mod)
- [x] Permissions & visibility table (no live attendance)
- [x] Prototype vs MVP vs Figma vs future native distinguished
- [x] Actionable handoff notes for HERO-5/6/7/24
- [x] Role-neutral `/settings/security` for optional password (photographer-only inclusive)
- [x] Private originals vs authorized candidate previews clarified
- [x] `source` and `purpose` kept as separate fields; media discovery ≠ SurfHero eligibility

**Non-goals of HERO-4:** implementing OTP, Supabase schema, UI screens, or Expo.

---

## 13. HERO-7 implemented shells (provisional)

Auth-independent shells now exist in `apps/web`; they load **no private data** and do not guard access (guards and roles arrive with HERO-6).

- Public: `/rankings` (redirects), `/rankings/surfhero`, `/rankings/beachhero` (live ledger-backed standings via `@/lib/beachhero/rankings`), `/privacy`
- Surfer `/app`: `/app`, `/app/sessions`, `/app/sessions/new`, `/app/footage`, `/app/claims`
- Photographer `/studio`: `/studio`, `/studio/upload`, `/studio/drops`
- Moderator: `/mod` (access-messaging stub)
- Header/footer link to Rankings and `/sign-in` (route lands with HERO-6)
- Shared UI: `PageHeader`, `StatePanel` (loading/empty/error), `AppNav`, `StudioNav`

Remaining routes in this document (detail pages, settings, claims inbox, `/mod/*` sub-pages, etc.) are still future work.

</details>
