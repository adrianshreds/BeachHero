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

Accounting is **not** based on surviving resource rows (which would allow reserve → delete → retry). Each accepted client insert appends a row to append-only `rate_limit_events(actor_id, category, created_at)`, written only by security-definer triggers. Clients cannot insert/update/delete that table. Before counting, the trigger takes a transaction-scoped advisory lock on `(category || actor)` so concurrent requests at the boundary cannot both succeed past N.

Untrusted inserts also force server-assigned `created_at := now()` and reject client updates to `created_at`, so backdated/future timestamps cannot evade rolling windows or the 90-day retention age.

`service_role` / trusted postgres sessions are exempt from limit *checks* (fixtures and jobs). The retention purge prunes `rate_limit_events` older than 48 hours.

**Follow-up (not in this change):** identity-claim rate limit (20/day) belongs to **HERO-17** and is intentionally omitted here.

## Pilot 18+ gate

- Onboarding `/onboarding/role` requires an explicit “I’m 18 or older” confirmation.
- Stored as `profiles.adult_confirmed_at` (timestamptz). No birthdate is collected.
- Set only via `confirm_pilot_adult(p_confirm boolean)` (security definer) with **`p_confirm = true`**. Calls with `false`/`null` raise `BH_ADULT_REQUIRED:explicit_confirmation_required`. Raw client updates are rejected (`BH_ADULT_REQUIRED:adult_confirmed_at is not client-editable`).
- **Why authenticated (not service-only):** this is a self-attestation of the signed-in user’s own age. The RPC already binds to `auth.uid()` and requires an explicit true from the onboarding checkbox; routing it through service_role would not add integrity—only move the same attestation behind a server key. Defense against spoofing someone else’s age is the JWT subject, not hiding the RPC.
- Users without confirmation (including existing accounts) are routed back to onboarding before `/app`, `/studio`, or `/mod`.
- Content-creating inserts (upload reservations, footage searches, moderation reports) also reject unconfirmed users at the database with `BH_ADULT_REQUIRED:pilot_18_plus`.

## Search retention (90 days, no resurrection)

- Helper: `footage_search_retention_days()` → **90** (provisional).
- On cancel/withdraw: `footage_search_requests` are **tombstoned immediately** — beach/date/time/consent/referral/drop/session links cleared; `tombstoned_at` set; status `cancelled`. The invariant **cancelled ⇒ tombstoned and redacted** is enforced on every INSERT and UPDATE (not only status transitions).
- Once `tombstoned_at` is set, non-service clients cannot clear it, restore detail fields, or make the row matchable (`BH_RETENTION:tombstone is irreversible`).
- Aged live rows (≥ 90 days by server `created_at`) are tombstoned by `purge_footage_search_retention(as_of)` (service_role only, idempotent).
- Terminal `withdrawn` candidates keep ids/status/timestamps; `match_basis` becomes `redacted` and session linkage is cleared.
- Matching returns `request_tombstoned` / `request_not_matchable` and never creates new candidates for tombstones.

Ops (local / trusted server):

```bash
cd apps/web
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-search-retention
```

Hosted scheduling is **HERO-22**.
