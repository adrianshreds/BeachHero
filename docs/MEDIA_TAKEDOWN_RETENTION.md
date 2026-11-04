# Media takedown and retention (provisional)

**Status:** provisional defaults approved for HERO-19 Part A. Product can change the window or purge cadence later without redesigning the RPC shape.

## Policy

| Stage | Behavior |
| --- | --- |
| **Takedown** | A moderator calls `take_down_media_asset`. Access is blocked immediately via `moderation_status = 'removed'` on public gallery, `/api/media/[id]/content`, `/api/footage/[candidateId]/content`, authorized footage candidates, and Storage RLS for `media-public`. **Storage bytes stay at the original bucket/path** (no SQL rename). Audit row stores ids, reason, moderator, timestamps, and the real Storage key for later purge — never content. |
| **Appeal / reinstate** | **30 days** from takedown (`media_takedown_appeal_days()`). `reinstate_media_asset` restores the prior visibility/moderation only through normal rules (public reapproval still needs a live object at `storage_path`). Bytes were never moved. Surfer footage access is **not** restored: the takedown withdraws footage candidates (HERO-16 reconcile), and reinstatement leaves them withdrawn, so the photographer must authorize the surfer again (provisional; a follow-up may restore exactly the candidates the takedown withdrew if consent is still active). |
| **Purge** | After the window, ops lists due items in SQL (`list_revoked_media_due_for_purge`), deletes bytes via the **Storage API** (`storage.from(bucket).remove([original_path])`), confirms absence, then records completion for the exact successes (`complete_revoked_media_purge`). Idempotent; never deletes a path that is live approved/ready or belongs to a non-removed asset. SQL must not `DELETE` `storage.objects` (orphans backend bytes). |

Self-review: a moderator who uploaded the media cannot take it down or reinstate it.

Report triage (`triage_moderation_report`) does **not** take down media. Use the takedown action on `/mod/reports/[id]` (or the RPC) separately.

## Why not SQL-rename Storage objects

Updating `storage.objects.name` in SQL only moves the **metadata** row. The physical object in the Storage backend stays under the original key. That divergence causes:

- downloads of the renamed (`.revoked-*`) key to fail even when bytes exist
- `Storage API remove(revoked_name)` to delete metadata while orphaning backend bytes
- reinstatement / purge to target the wrong key

HERO-19 audited take_down / reinstate therefore keep the original key and rely on `moderation_status` + app proxies + Storage RLS for access blocking.

## Run the purge (ops)

Scheduling on hosted infra is **out of scope** (HERO-22). Manually:

```bash
cd apps/web
# Dry-run listing only
PURGE_DRY_RUN=1 SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media

# Apply (Storage API delete + exact-event completion; exits non-zero on failures)
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media
```

SQL helpers (service_role only): `list_revoked_media_due_for_purge` and `complete_revoked_media_purge`. Do not delete Storage objects with SQL.

## Follow-ups

- **HERO-15 public revocation renames metadata via SQL; bytes remain under the original key; needs a Storage API based fix.** Non-audited leave-gallery transitions (visibility / eligibility changes outside `take_down_media_asset`) still run the HERO-15 `media_assets_public_takedown` SQL rename. Those `.revoked-*` metadata rows are **excluded** from HERO-19 purge listing so we never `remove(.revoked-*)` and orphan backend bytes. A follow-up should move or delete via the Storage API (never SQL rename/delete).
- Photographer delete/withdraw of **ready** media: owners today may only delete incomplete `uploading` reservations. Ready media should later share this block-then-purge lifecycle.
- HERO-25 AI moderator can reuse the audited security-definer + `beachhero.*` session-flag pattern for a narrow `hide_media_pending_review` RPC (no purge).
- Rate limits, consent-withdrawal/account-deletion/export, search-request retention, and the 18+ age gate remain separate.
