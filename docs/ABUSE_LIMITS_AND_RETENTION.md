# Abuse limits, pilot 18+ gate, and search retention (HERO-19 B1)

**Status:** provisional policy defaults for the web pilot. Product may change the numbers later without redesigning enforcement.

## Rate limits (database-enforced)

Limits are enforced by `BEFORE INSERT` triggers so they hold even if a client calls Supabase directly. Tunables live in immutable SQL helpers:

| Action | Helper | Provisional default |
| --- | --- | --- |
| Media upload reservations (`media_assets` insert) | `media_upload_reservation_limit_per_hour()` | **200 / rolling hour / photographer** |
| Moderation reports | `moderation_report_limit_per_day()` | **10 / rolling 24h / user** |
| Find-footage searches | `footage_search_request_limit_per_day()` | **20 / rolling 24h / surfer** |

Stable error marker: `BH_RATE_LIMIT:<code>` where `<code>` is `media_upload_reservations`, `moderation_reports`, or `footage_search_requests`.

`service_role` / trusted postgres sessions are exempt (fixtures and jobs).

**Follow-up (not in this change):** identity-claim rate limit (20/day) belongs to **HERO-17** and is intentionally omitted here.

## Pilot 18+ gate

- Onboarding `/onboarding/role` requires an explicit “I’m 18 or older” confirmation.
- Stored as `profiles.adult_confirmed_at` (timestamptz). No birthdate is collected.
- Set only via `confirm_pilot_adult()` (security definer). Raw client updates are rejected (`BH_ADULT_REQUIRED:adult_confirmed_at is not client-editable`).
- Users without confirmation (including existing accounts) are routed back to onboarding before `/app`, `/studio`, or `/mod`.
- Content-creating inserts (upload reservations, footage searches, moderation reports) also reject unconfirmed users at the database with `BH_ADULT_REQUIRED:pilot_18_plus`.

## Search retention (90 days, no resurrection)

- Helper: `footage_search_retention_days()` → **90** (provisional).
- On cancel/withdraw: `footage_search_requests` are **tombstoned immediately** — beach/date/time/consent/referral/drop/session links cleared; `tombstoned_at` set; status `cancelled`.
- Aged live rows (≥ 90 days) are tombstoned by `purge_footage_search_retention(as_of)` (service_role only, idempotent).
- Terminal `withdrawn` candidates keep ids/status/timestamps; `match_basis` becomes `redacted` and session linkage is cleared.
- Matching returns `request_tombstoned` / `request_not_matchable` and never creates new candidates for tombstones.

Ops (local / trusted server):

```bash
cd apps/web
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-search-retention
```

Hosted scheduling is **HERO-22**.
