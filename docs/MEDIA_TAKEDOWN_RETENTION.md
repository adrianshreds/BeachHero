# Media takedown and retention (provisional)

**Status:** provisional defaults approved for HERO-19 Part A. Product can change the window or purge cadence later without redesigning the RPC shape.

## Policy

| Stage | Behavior |
| --- | --- |
| **Takedown** | A moderator calls `take_down_media_asset`. Access is blocked immediately on public gallery, `/api/media/[id]/content`, `/api/footage/[candidateId]/content`, and authorized footage candidates. Storage object is renamed to `<path>.revoked-<uuid>`. Audit row stores ids, reason, moderator, timestamps only — never content. |
| **Appeal / reinstate** | **30 days** from takedown (`media_takedown_appeal_days()`). `reinstate_media_asset` restores the prior visibility/moderation only through normal rules (public reapproval still needs a live object at `storage_path`). |
| **Purge** | After the window, a trusted service-role/postgres step permanently deletes revoked Storage bytes and clears retained path fields on the audit row (`purged_at` set). Idempotent; never deletes active approved content. |

Self-review: a moderator who uploaded the media cannot take it down or reinstate it.

Report triage (`triage_moderation_report`) does **not** take down media. Use the takedown action on `/mod/reports/[id]` (or the RPC) separately.

## Run the purge (ops)

Scheduling on hosted infra is **out of scope** (HERO-22). Manually:

```bash
cd apps/web
# Dry-run listing only
PURGE_DRY_RUN=1 SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media

# Apply
SUPABASE_SERVICE_ROLE_KEY=… npm run ops:purge-revoked-media
```

Or from SQL as a trusted role:

```sql
select * from public.purge_expired_revoked_media_storage(100);
```

## Follow-ups

- Photographer delete/withdraw of **ready** media: owners today may only delete incomplete `uploading` reservations. Ready media should later share this block-then-purge lifecycle.
- HERO-25 AI moderator can reuse the audited security-definer + `beachhero.*` session-flag pattern for a narrow `hide_media_pending_review` RPC (no purge).
- Rate limits, consent-withdrawal/account-deletion/export, search-request retention, and the 18+ age gate remain separate.
