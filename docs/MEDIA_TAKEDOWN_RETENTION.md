# Media takedown and retention (provisional)

**Status:** provisional defaults approved for HERO-19 Part A. Product can change the window or purge cadence later without redesigning the RPC shape.

## Policy

| Stage | Behavior |
| --- | --- |
| **Takedown / withdrawal** | A moderator calls `take_down_media_asset`, or the owner calls `withdraw_own_media_asset` for ready media. Access is blocked immediately via `moderation_status = 'removed'` and/or `status = 'removed'` on public gallery, `/api/media/[id]/content`, `/api/footage/[candidateId]/content`, authorized footage candidates, and Storage RLS for **both** buckets — including owner and moderator SELECT / signed-URL minting (service_role only). Owner INSERT/UPDATE at a removed asset key is denied. Audit row stores ids, reason, actor, timestamps, the original Storage key, and a **deterministic** quarantine key `media-private/quarantine/<event_id>/<basename>` **before any Storage step**. The server then claims a per-event Storage lease and quarantines bytes via the **Storage API** with a both-location resume (`record_media_quarantine` requires the lease token). `media_assets.storage_path` keeps pointing at the original key. Outstanding path-bound signed URLs for the original key fail after the move. Failures leave `quarantine_status = 'pending'` (ops reconcile retries); status still blocks access. |
| **Appeal / reinstate** | **30 days** from takedown (`media_takedown_appeal_days()`). Moderator takedowns only: `begin_media_reinstatement` requires `quarantine_status = 'done'`, no unexpired Storage lease, and a live deadline (`clock_timestamp()`), then sets `reinstate_status = 'restoring'`. Then claim restore lease → idempotent Storage restore (quarantine → original with **overwrite**, size-match before quarantine delete). Then `complete_media_reinstatement` (service_role + lease token). If begin fails, **no Storage operation happens**. If restore/complete fails, the event stays `restoring` for ops reconcile; `abandon_stale_media_reinstatement` returns stuck restoring events to idle when the lease is expired and restore is older than `media_reinstatement_stale_hours()` (24) or past the deadline. Owner withdrawals and `legacy_takedown` events are not reinstated. Surfer footage access is **not** restored after moderator reinstate: the takedown withdraws footage candidates (HERO-16 reconcile), and reinstatement leaves them withdrawn, so the photographer must authorize the surfer again (provisional). |
| **Purge** | After the window, ops lists due items in SQL (`list_revoked_media_due_for_purge`; **skips `restoring` and unexpired leases**), claims a purge lease, deletes bytes via the **Storage API** at the **quarantine** key when done, or **both** original and quarantine keys when quarantine is not confirmed done (re-validates the lease before each remove), confirms absence, then records completion (`complete_revoked_media_purge` + lease token). Idempotent; never deletes a path that is live (non-removed on both axes) or approved/ready. SQL must not `DELETE` `storage.objects` (orphans backend bytes). |

Self-review: a moderator who uploaded the media cannot take it down or reinstate it.

Report triage (`triage_moderation_report`) does **not** take down media. Use the takedown action on `/mod/reports/[id]` (or the RPC) separately.

## State machines (words)

### Storage lease (per event)

Every Storage worker (quarantine / restore / purge) must:

1. `claim_media_storage_op(event_id, op, ttl)` — `SELECT … FOR UPDATE`; grants only when there is no unexpired lease and state matches the op.
2. Re-validate with `validate_media_storage_lease` immediately before each move, copy, and remove.
3. Pass the lease token into `record_media_quarantine` / `complete_media_reinstatement` / `complete_revoked_media_purge`, which release the lease.

`begin_media_reinstatement` and purge listing skip events with an unexpired lease. Expired leases are reclaimable.

### Quarantine

1. **Authorize / record** — takedown or withdrawal RPC sets removed status, inserts `media_takedown_events` with `quarantine_status = pending` and the deterministic quarantine destination already filled.
2. **Claim lease** — `claim_media_storage_op(..., 'quarantine')` (requires `reinstate_status = idle`, not purged, quarantine not done).
3. **Idempotent Storage** — inspect both original and quarantine locations:
   - original present, quarantine absent → same-bucket move, or cross-bucket copy (`upsert: true`) then continue
   - both present → verify destination size via list metadata, remove original
   - original absent, quarantine present → proceed to record completion
   - both absent → error (never record completion)
4. **Complete** — `record_media_quarantine` marks `quarantine_status = done` only when the predetermined bucket/path match and the quarantine lease token is valid.

### Reinstate

1. **Authorize / record** — `begin_media_reinstatement` (moderator JWT): self-review, event type, deadline via `clock_timestamp()`, not purged, **`quarantine_status = done`**, no unexpired lease → `reinstate_status = restoring`.
2. **Claim lease** — `claim_media_storage_op(..., 'restore')`.
3. **Idempotent Storage** — always run both-location logic; copy quarantine → original with overwrite so reviewed bytes win; remove quarantine only when destination size matches; confirm quarantine absent before complete.
4. **Complete** — `complete_media_reinstatement` (service_role + restore lease token) restores asset fields under the transition guard and sets `reinstated_at`.

### Legacy `.revoked-*` cleanup

1. **Authorize / record** — `discover_legacy_revoked_object_cleanups` inserts `legacy_revoked_object_cleanups` rows (**unique** on bucket + revoked_name) **before** any metadata edit. Live originals (asset with `moderation_status <> removed` **and** `status <> removed`) are skipped. Terminal removed assets get a `legacy_takedown` event (moderator null; `taken_down_at` from the revoked `storage.objects.updated_at`, else now); reinstate is not allowed; purge waits for `eligible_at`. `legacy_takedown` is **excluded** from `list_pending_media_quarantine` (legacy bytes use the cleanup row).
2. **Idempotent Storage** — from the durable row: realign metadata if still named `.revoked-*` → Storage API delete of `original_name` → confirm absence. If realign returns false and both names are already absent, confirm absence and complete.
3. **Complete** — `complete_legacy_revoked_object_cleanup`; failures keep the row pending with `last_error` so a fresh run retries even when the `.revoked-*` name is gone.

## Why Storage API quarantine (not SQL rename)

Updating `storage.objects.name` in SQL only moves the **metadata** row. The physical object in the Storage backend stays under the original key. That divergence causes:

- downloads of the renamed (`.revoked-*`) key to fail even when bytes exist
- `Storage API remove(revoked_name)` to delete metadata while orphaning backend bytes
- reinstatement / purge to target the wrong key

Signed URLs are bound to the object path and are **not** re-checked against RLS at download time. The only way to revoke outstanding signed URLs is to **move or delete the object through the Storage API**.

HERO-19 therefore: (1) blocks new access with status + Storage SELECT/INSERT/UPDATE policies (removed keys denied), (2) quarantines via Storage API move / cross-bucket copy+remove under a per-event lease, (3) keeps `media_assets.storage_path` on the original key for reinstate.

The HERO-15 `media_assets_public_takedown` trigger is a **no-op** (no SQL rename).

### Known limitation — non-takedown gallery exits

Non-audited leave-gallery transitions without a dedicated server quarantine path (for example a moderator reject of approved public media that is not `removed` via `take_down_media_asset`) rely on gallery eligibility + RLS. **Previously minted path-bound signed URLs are not revoked** by status alone; delivery is app-proxied and the object is no longer gallery-listed. Audited takedown/withdrawal quarantine is what invalidates outstanding signed URLs.

## Legacy HERO-15 `.revoked-*` orphans

Older SQL renames left metadata named `<original>.revoked-<uuid>` while backend bytes stayed under `<original>`. Ops reconcile (`npm run ops:reconcile-quarantine`):

1. Discovers candidates into `legacy_revoked_object_cleanups` before any metadata edit.
2. Skips and reports when a **live** `media_assets` row references `<original>`, or when retention has not elapsed.
3. Otherwise realigns metadata back to `<original>` via the one permitted SQL edit (`realign_legacy_revoked_storage_metadata`), then deletes through the Storage API, confirms absence, marks the cleanup row done. Already-absent pairs complete without delete.

## Run ops (manual; scheduling = HERO-22)

```bash
cd apps/web

# Retry pending quarantines + restoring reinstatements (incl. abandon stale) + legacy cleanup rows
QUARANTINE_DRY_RUN=1 SUPABASE_SERVICE_ROLE_KEY=… npm run ops:reconcile-quarantine
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:reconcile-quarantine

# Purge expired retention events (quarantine or both keys when pending)
PURGE_DRY_RUN=1 SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media
```

SQL helpers: `claim_media_storage_op`, `validate_media_storage_lease`, `list_pending_media_quarantine`, `record_media_quarantine`, `begin_media_reinstatement`, `complete_media_reinstatement`, `abandon_stale_media_reinstatement`, `list_pending_media_reinstatements`, `list_revoked_media_due_for_purge`, `complete_revoked_media_purge`, `discover_legacy_revoked_object_cleanups`, `list_legacy_revoked_metadata_for_reconcile`, `realign_legacy_revoked_storage_metadata`, `complete_legacy_revoked_object_cleanup`. Do not delete Storage objects with SQL (except the documented legacy metadata realign).

## Follow-ups

- HERO-25 AI moderator can reuse the audited security-definer + `beachhero.*` session-flag pattern for a narrow `hide_media_pending_review` RPC (no purge).
- Rate limits, consent-withdrawal/account-deletion/export, search-request retention, and the 18+ age gate remain separate.
