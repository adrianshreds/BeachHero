-- HERO-15 follow-up: remove client-executable raw Storage path resolvers and
-- block public reapproval when the Storage object at storage_path is missing.
--
-- Revocation / republish model (documented):
-- * Clients (anon + authenticated) must never receive Storage bucket/path values.
-- * resolve_public_gallery_storage / resolve_footage_preview_media are service_role only.
--   Trusted app servers look up paths after independent session authorization checks.
-- * Public takedown renames media-public objects to "<path>.revoked-<uuid>" (Storage
--   protect_delete blocks hard DELETE). The renamed blob is retained as an orphan until
--   a later cleanup job; it is not deleted by this trigger.
-- * Re-entering approved public gallery eligibility requires an existing Storage object
--   at the row's current storage_bucket/storage_path. Removed → approved with a stale
--   path (object already renamed away) is rejected. Safe republish = upload/copy a new
--   object, point storage_path at it (trusted reviewer), then approve.

-- ---------------------------------------------------------------------------
-- Raw path resolvers: service_role only
-- ---------------------------------------------------------------------------

revoke all on function public.resolve_public_gallery_storage(uuid)
  from public, anon, authenticated;
grant execute on function public.resolve_public_gallery_storage(uuid) to service_role;

comment on function public.resolve_public_gallery_storage(uuid) is
  'Service-role only. Returns Storage refs for currently approved public gallery media. App servers must re-check gallery eligibility before calling; never expose paths to clients.';

revoke all on function public.resolve_footage_preview_media(uuid)
  from public, anon, authenticated;
grant execute on function public.resolve_footage_preview_media(uuid) to service_role;

comment on function public.resolve_footage_preview_media(uuid) is
  'Service-role only. Returns private Storage refs for a candidate. App servers must independently verify caller ownership + visible_to_surfer before using; never expose paths to clients.';

-- ---------------------------------------------------------------------------
-- Public gallery reapproval requires a live Storage object at storage_path
-- ---------------------------------------------------------------------------

create or replace function public.media_assets_public_reapproval_guard()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  entering boolean;
  was_eligible boolean := false;
  path_changed boolean := false;
begin
  entering :=
    new.visibility = 'public'
    and new.moderation_status = 'approved'
    and new.status = 'ready'
    and new.storage_bucket = 'media-public';

  if not entering then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    was_eligible :=
      old.visibility = 'public'
      and old.moderation_status = 'approved'
      and old.status = 'ready'
      and old.storage_bucket = 'media-public';
    path_changed :=
      old.storage_path is distinct from new.storage_path
      or old.storage_bucket is distinct from new.storage_bucket;
  end if;

  -- INSERT into public eligibility, leave→enter, or path change while eligible.
  if tg_op = 'INSERT' or not was_eligible or path_changed then
    if not exists (
      select 1
      from storage.objects o
      where o.bucket_id = new.storage_bucket
        and o.name = new.storage_path
    ) then
      raise exception
        'cannot approve public gallery media without an existing Storage object at storage_path';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists media_assets_public_reapproval_guard on public.media_assets;
create trigger media_assets_public_reapproval_guard
  before insert or update on public.media_assets
  for each row
  execute function public.media_assets_public_reapproval_guard();

comment on function public.media_assets_public_reapproval_guard() is
  'Rejects public gallery approval/republish when media-public storage_path has no live Storage object (e.g. after takedown rename). Orphaned .revoked-* blobs are retained until cleanup.';

comment on function public.media_assets_public_takedown() is
  'Renames media-public Storage objects to <path>.revoked-<uuid> when media leaves approved public gallery eligibility so path-bound signed URLs fail. Does not hard-delete; orphans retained until cleanup.';
