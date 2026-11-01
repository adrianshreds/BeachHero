-- HERO-10 follow-up: close capture-provenance bypasses on ready/reviewed media.
-- Ordinary clients must not detach/reassign, rewrite capture times, or hard-delete
-- ready/public/approved media to unlock a Surf Drop. Incomplete uploading
-- reservations remain deletable for cleanup/retry.

-- ---------------------------------------------------------------------------
-- Owner DELETE: only incomplete uploading reservations (not ready/reviewed)
-- ---------------------------------------------------------------------------

drop policy if exists media_assets_owner_delete on public.media_assets;
create policy media_assets_owner_delete
  on public.media_assets for delete
  using (
    public.is_moderator()
    or (
      photographer_id = auth.uid()
      and status = 'uploading'
      and moderation_status = 'pending'
      and storage_bucket = 'media-private'
    )
  );

-- ---------------------------------------------------------------------------
-- Client guard: freeze capture provenance once ready or in public review
-- ---------------------------------------------------------------------------

create or replace function public.media_assets_client_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  finalize_id text;
begin
  if public.is_trusted_reviewer() then
    return new;
  end if;

  finalize_id := nullif(current_setting('beachhero.finalizing_media_id', true), '');

  if tg_op = 'INSERT' then
    if new.status is distinct from 'uploading' then
      raise exception 'clients may only insert uploading media reservations';
    end if;
    new.moderation_status := 'pending';
    new.status := 'uploading';
    if new.storage_bucket is distinct from 'media-private' then
      raise exception 'photographers must upload to media-private until moderation publishes';
    end if;
    if new.declared_byte_size is null or new.declared_byte_size <= 0 then
      raise exception 'upload reservation requires declared_byte_size';
    end if;
    if new.content_type is null or length(trim(new.content_type)) = 0 then
      raise exception 'upload reservation requires content_type';
    end if;
    if lower(new.content_type) not in (
      'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'
    ) then
      raise exception 'unsupported media content_type for upload reservation';
    end if;
    return new;
  end if;

  if new.photographer_id is distinct from old.photographer_id then
    raise exception 'cannot reassign media photographer';
  end if;
  if new.moderation_status is distinct from old.moderation_status then
    raise exception 'only moderators or trusted publishers may change media moderation_status';
  end if;
  if new.storage_bucket is distinct from old.storage_bucket
     and new.storage_bucket = 'media-public' then
    raise exception 'only trusted publishers may move media into media-public';
  end if;
  if new.visibility = 'public'
     and new.moderation_status = 'approved'
     and old.moderation_status is distinct from 'approved' then
    raise exception 'clients cannot self-approve public media';
  end if;

  -- Prepared upload reservation fields stay fixed for ordinary clients.
  if old.status = 'uploading' or old.status = 'ready' then
    if new.storage_path is distinct from old.storage_path
       or new.storage_bucket is distinct from old.storage_bucket
       or new.declared_byte_size is distinct from old.declared_byte_size
       or new.content_type is distinct from old.content_type
       or new.media_type is distinct from old.media_type
       or new.beach_id is distinct from old.beach_id then
      raise exception 'prepared upload metadata is immutable without trusted review';
    end if;
  end if;

  -- Status transitions: clients may not promote to ready except via finalize RPC.
  if new.status is distinct from old.status then
    if old.status = 'uploading'
       and new.status = 'ready'
       and finalize_id is not distinct from new.id::text then
      null;
    elsif old.status = 'ready' and new.status = 'removed' then
      null;
    else
      raise exception
        'clients cannot change media status to %; use finalize_media_upload for ready',
        new.status;
    end if;
  end if;

  -- Ready, public-review, or approved media: capture provenance is immutable.
  -- Prevents detach/reassign or capture rewrites that would bypass Surf Drop locks.
  if old.status = 'ready'
     or old.visibility = 'public'
     or old.moderation_status = 'approved'
     or old.storage_bucket = 'media-public' then
    if new.surf_drop_id is distinct from old.surf_drop_id
       or new.capture_local_date is distinct from old.capture_local_date
       or new.capture_taken_at is distinct from old.capture_taken_at
       or new.beach_id is distinct from old.beach_id
       or new.media_type is distinct from old.media_type
       or new.storage_path is distinct from old.storage_path
       or new.storage_bucket is distinct from old.storage_bucket then
      raise exception
        'ready or reviewed media capture provenance is immutable without trusted re-review';
    end if;
  end if;

  -- After approval / public publication, also lock visibility/gallery fields.
  if old.moderation_status = 'approved'
     or old.storage_bucket = 'media-public' then
    if new.visibility is distinct from old.visibility then
      raise exception 'approved media provenance fields are immutable without trusted re-review';
    end if;
    if new.status is distinct from old.status
       and new.status not in ('removed') then
      raise exception 'clients may only request removal of approved media, not alter gallery status freely';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists media_assets_client_guard on public.media_assets;
create trigger media_assets_client_guard
  before insert or update on public.media_assets
  for each row execute function public.media_assets_client_guard();

comment on function public.media_assets_client_guard() is
  'Blocks client ready bypasses and freezes capture provenance on ready/public/approved media.';
