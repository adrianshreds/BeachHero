-- HERO-15 follow-up: minimize public projections and harden revocation.
--
-- Revocation model (documented):
-- * Public gallery clients never receive Storage bucket/path or photographer IDs.
-- * Public + private media bytes are delivered via authenticated/app proxy routes that
--   re-check authorization on every request (no reusable client-held Storage signed URLs).
-- * Moderator takedown / unpublish of public media deletes the media-public Storage object
--   so any previously minted Storage signed URL fails at the Storage layer.
-- * Private authorization withdrawal does not delete photographer-owned private objects;
--   proxy delivery stops immediately because every request re-checks visible_to_surfer.

-- ---------------------------------------------------------------------------
-- Public gallery: attribution + display fields only
-- ---------------------------------------------------------------------------

drop view if exists public.media_public_gallery;

create view public.media_public_gallery
with (security_invoker = false)
as
select
  m.id,
  m.beach_id,
  b.slug as beach_slug,
  b.name as beach_name,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as photographer_display_name,
  m.media_type,
  m.capture_local_date,
  m.width_px,
  m.height_px,
  m.duration_seconds
from public.media_assets m
join public.beaches b on b.id = m.beach_id
join public.profiles p on p.id = m.photographer_id
where m.visibility = 'public'
  and m.moderation_status = 'approved'
  and m.status = 'ready'
  and m.storage_bucket = 'media-public'
  and b.is_public;

grant select on public.media_public_gallery to anon, authenticated;

comment on view public.media_public_gallery is
  'Approved public Surf Drop media for beach galleries. No photographer IDs, Storage paths, or internal moderation fields.';

-- ---------------------------------------------------------------------------
-- Server-only resolver for public gallery Storage refs (service/trusted use)
-- ---------------------------------------------------------------------------

create or replace function public.resolve_public_gallery_storage(p_media_id uuid)
returns table (storage_bucket text, storage_path text, media_type public.media_type, content_type text)
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Callable by authenticated app servers after they already decided to serve;
  -- still re-checks approved public gallery eligibility so anon RPC abuse cannot
  -- resolve private paths.
  return query
  select
    m.storage_bucket,
    m.storage_path,
    m.media_type,
    m.content_type
  from public.media_assets m
  join public.beaches b on b.id = m.beach_id
  where m.id = p_media_id
    and m.visibility = 'public'
    and m.moderation_status = 'approved'
    and m.status = 'ready'
    and m.storage_bucket = 'media-public'
    and b.is_public;
end;
$$;

revoke all on function public.resolve_public_gallery_storage(uuid) from public, anon;
grant execute on function public.resolve_public_gallery_storage(uuid) to authenticated, service_role;

comment on function public.resolve_public_gallery_storage(uuid) is
  'Returns Storage refs only for currently approved public gallery media. Not for anonymous clients.';

-- ---------------------------------------------------------------------------
-- Footage inbox: status UI fields only (no storage paths / linkage IDs)
-- ---------------------------------------------------------------------------

drop view if exists public.footage_inbox;

create view public.footage_inbox
with (security_invoker = false)
as
select
  c.id as candidate_id,
  c.authorization_status,
  c.created_at,
  c.updated_at,
  m.media_type,
  m.capture_local_date,
  coalesce(nullif(btrim(p.display_name), ''), 'BeachHero member') as photographer_display_name,
  b.slug as beach_slug,
  b.name as beach_name,
  (
    c.authorization_status = 'visible_to_surfer'
    and m.status = 'ready'
    and m.moderation_status is distinct from 'rejected'
    and m.moderation_status is distinct from 'removed'
  ) as preview_available
from public.footage_candidates c
join public.media_assets m on m.id = c.media_asset_id
join public.profiles p on p.id = m.photographer_id
join public.beaches b on b.id = m.beach_id
where c.surfer_id = auth.uid();

revoke all on public.footage_inbox from public, anon;
grant select on public.footage_inbox to authenticated;

comment on view public.footage_inbox is
  'Minimal Your Footage inbox. No media_asset_id, match_basis, search/session IDs, or Storage paths.';

-- ---------------------------------------------------------------------------
-- Resolve authorized private preview media id for the calling surfer
-- ---------------------------------------------------------------------------

create or replace function public.resolve_footage_preview_media(p_candidate_id uuid)
returns table (
  media_asset_id uuid,
  storage_bucket text,
  storage_path text,
  media_type public.media_type,
  content_type text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return;
  end if;

  return query
  select
    m.id,
    m.storage_bucket,
    m.storage_path,
    m.media_type,
    m.content_type
  from public.footage_candidates c
  join public.media_assets m on m.id = c.media_asset_id
  where c.id = p_candidate_id
    and c.surfer_id = auth.uid()
    and c.authorization_status = 'visible_to_surfer'
    and m.status = 'ready'
    and m.moderation_status is distinct from 'rejected'
    and m.moderation_status is distinct from 'removed';
end;
$$;

revoke all on function public.resolve_footage_preview_media(uuid) from public, anon;
grant execute on function public.resolve_footage_preview_media(uuid) to authenticated;

comment on function public.resolve_footage_preview_media(uuid) is
  'Surfer-scoped private preview resolver. Empty when withdrawn/pending/removed.';

-- ---------------------------------------------------------------------------
-- Public takedown: remove media-public Storage object when unpublished
-- ---------------------------------------------------------------------------

create or replace function public.media_assets_public_takedown()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  was_public_gallery boolean;
  still_public_gallery boolean;
begin
  was_public_gallery :=
    old.visibility = 'public'
    and old.moderation_status = 'approved'
    and old.status = 'ready'
    and old.storage_bucket = 'media-public';

  still_public_gallery :=
    new.visibility = 'public'
    and new.moderation_status = 'approved'
    and new.status = 'ready'
    and new.storage_bucket = 'media-public';

  -- Storage.protect_delete blocks DELETE; rename so prior signed URLs (path-bound) fail.
  if was_public_gallery and not still_public_gallery then
    update storage.objects
    set name = old.storage_path || '.revoked-' || gen_random_uuid()::text
    where bucket_id = 'media-public'
      and name = old.storage_path;
  end if;

  if was_public_gallery
     and still_public_gallery
     and old.storage_path is distinct from new.storage_path then
    update storage.objects
    set name = old.storage_path || '.revoked-' || gen_random_uuid()::text
    where bucket_id = 'media-public'
      and name = old.storage_path;
  end if;

  return new;
end;
$$;

drop trigger if exists media_assets_public_takedown on public.media_assets;
create trigger media_assets_public_takedown
  after update on public.media_assets
  for each row
  execute function public.media_assets_public_takedown();

comment on function public.media_assets_public_takedown() is
  'Renames media-public Storage objects when media leaves approved public gallery eligibility so path-bound signed URLs fail.';
