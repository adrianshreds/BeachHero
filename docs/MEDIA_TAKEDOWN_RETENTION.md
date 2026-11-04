# Media takedown and retention (provisional)

**Status:** provisional defaults approved for HERO-19 Part A. Product can change the window or purge cadence later without redesigning the RPC shape.

## Policy

| Stage | Behavior |
| --- | --- |
| **Takedown / withdrawal** | A moderator calls `take_down_media_asset`, or the owner calls `withdraw_own_media_asset` for ready media. Access is blocked immediately via `moderation_status = 'removed'` and/or `status = 'removed'` on public gallery, `/api/media/[id]/content`, `/api/footage/[candidateId]/content`, authorized footage candidates, and Storage RLS for **both** buckets — including owner and moderator SELECT / signed-URL minting (service_role only). Audit row stores ids, reason, actor, timestamps, and the original Storage key. The server then quarantines bytes via the **Storage API** into `media-private` `quarantine/<event_id>/<basename>` (`record_media_quarantine`). `media_assets.storage_path` keeps pointing at the original key. Outstanding path-bound signed URLs for the original key fail after the move. Failures leave `quarantine_status = 'pending'` (ops reconcile retries); status still blocks access. |
| **Appeal / reinstate** | **30 days** from takedown (`media_takedown_appeal_days()`). Moderator takedowns only: Storage API move back to the original key first (confirm), then `reinstate_media_asset` restores prior visibility/moderation/status through normal rules. If the move back fails, do not reinstate. Owner withdrawals are not reinstated through this RPC. Surfer footage access is **not** restored after moderator reinstate: the takedown withdraws footage candidates (HERO-16 reconcile), and reinstatement leaves them withdrawn, so the photographer must authorize the surfer again (provisional). |
| **Purge** | After the window, ops lists due items in SQL (`list_revoked_media_due_for_purge`), deletes bytes via the **Storage API** at the **quarantine** key (or the original key when quarantine never completed), confirms absence, then records completion (`complete_revoked_media_purge`). Idempotent; never deletes a path that is live approved/ready or belongs to a non-removed asset. SQL must not `DELETE` `storage.objects` (orphans backend bytes). |

Self-review: a moderator who uploaded the media cannot take it down or reinstate it.

Report triage (`triage_moderation_report`) does **not** take down media. Use the takedown action on `/mod/reports/[id]` (or the RPC) separately.

## Why Storage API quarantine (not SQL rename)

Updating `storage.objects.name` in SQL only moves the **metadata** row. The physical object in the Storage backend stays under the original key. That divergence causes:

- downloads of the renamed (`.revoked-*`) key to fail even when bytes exist
- `Storage API remove(revoked_name)` to delete metadata while orphaning backend bytes
- reinstatement / purge to target the wrong key

Signed URLs are bound to the object path and are **not** re-checked against RLS at download time. The only way to revoke outstanding signed URLs is to **move or delete the object through the Storage API**.

HERO-19 therefore: (1) blocks new access with status + Storage SELECT policies, (2) quarantines via Storage API move / cross-bucket copy+remove, (3) keeps `media_assets.storage_path` on the original key for reinstate.

The HERO-15 `media_assets_public_takedown` trigger is a **no-op** (no SQL rename). Non-audited leave-gallery transitions without a dedicated server quarantine path (for example a moderator reject of approved public media that is not `removed`) rely on gallery eligibility + RLS; residual path-bound signed URLs from before such a change are a documented limitation unless a server path quarantines them.

## Legacy HERO-15 `.revoked-*` orphans

Older SQL renames left metadata named `<original>.revoked-<uuid>` while backend bytes stayed under `<original>`. Ops reconcile (`npm run ops:reconcile-quarantine`):

1. Lists candidates older than the retention window (`list_legacy_revoked_metadata_for_reconcile`).
2. Skips and reports when a live `media_assets` row references `<original>` or metadata already exists at `<original>`.
3. Otherwise realigns metadata back to `<original>` via the one permitted SQL edit (`realign_legacy_revoked_storage_metadata`), then deletes through the Storage API, confirms absence.

## Run ops (manual; scheduling = HERO-22)

```bash
cd apps/web

# Retry pending quarantines + legacy .revoked-* cleanup
QUARANTINE_DRY_RUN=1 SUPABASE_SERVICE_ROLE_KEY=… npm run ops:reconcile-quarantine
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:reconcile-quarantine

# Purge expired retention events (quarantine or original key)
PURGE_DRY_RUN=1 SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media
```

SQL helpers (service_role only): `list_pending_media_quarantine`, `record_media_quarantine`, `list_revoked_media_due_for_purge`, `complete_revoked_media_purge`, `list_legacy_revoked_metadata_for_reconcile`, `realign_legacy_revoked_storage_metadata`. Do not delete Storage objects with SQL (except the documented legacy metadata realign).

## Follow-ups

- HERO-25 AI moderator can reuse the audited security-definer + `beachhero.*` session-flag pattern for a narrow `hide_media_pending_review` RPC (no purge).
- Rate limits, consent-withdrawal/account-deletion/export, search-request retention, and the 18+ age gate remain separate.
