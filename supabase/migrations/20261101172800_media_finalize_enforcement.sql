-- HERO-9: database-enforced upload finalization.
-- Ordinary clients cannot INSERT/UPDATE media to ready without a verified Storage object.
-- Finalization goes through finalize_media_upload(), which checks storage.objects metadata.

-- ---------------------------------------------------------------------------
-- Client guard: reservations stay uploading; prepared metadata is immutable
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
      -- Authorized finalize_media_upload() session variable.
      null;
    elsif old.status = 'ready' and new.status = 'removed' then
      null;
    else
      raise exception
        'clients cannot change media status to %; use finalize_media_upload for ready',
        new.status;
    end if;
  end if;

  -- After approval / public publication, lock scoring and gallery provenance.
  if old.moderation_status = 'approved'
     or old.storage_bucket = 'media-public' then
    if new.beach_id is distinct from old.beach_id
       or new.capture_local_date is distinct from old.capture_local_date
       or new.capture_taken_at is distinct from old.capture_taken_at
       or new.storage_path is distinct from old.storage_path
       or new.storage_bucket is distinct from old.storage_bucket
       or new.surf_drop_id is distinct from old.surf_drop_id
       or new.media_type is distinct from old.media_type
       or new.visibility is distinct from old.visibility then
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

-- Require uploading + declared size/type on ordinary photographer inserts.
drop policy if exists media_assets_owner_insert on public.media_assets;
create policy media_assets_owner_insert
  on public.media_assets for insert
  with check (
    public.is_moderator()
    or (
      photographer_id = auth.uid()
      and public.has_role('photographer')
      and storage_bucket = 'media-private'
      and moderation_status = 'pending'
      and status = 'uploading'
      and declared_byte_size is not null
      and declared_byte_size > 0
      and content_type is not null
    )
  );

-- ---------------------------------------------------------------------------
-- finalize_media_upload: ownership + Storage object size/MIME verification
-- ---------------------------------------------------------------------------

create or replace function public.finalize_media_upload(p_media_id uuid)
returns public.media_assets
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media_assets;
  v_object storage.objects;
  v_size bigint;
  v_mime text;
begin
  if v_uid is null then
    raise exception 'authentication required';
  end if;
  if not public.has_role('photographer') and not public.is_moderator() then
    raise exception 'only photographers may finalize uploads';
  end if;

  select * into v_media
  from public.media_assets
  where id = p_media_id
  for update;

  if not found then
    raise exception 'media not found';
  end if;
  if v_media.photographer_id is distinct from v_uid and not public.is_moderator() then
    raise exception 'media not found for your account';
  end if;
  if v_media.storage_bucket is distinct from 'media-private' then
    raise exception 'only private uploads can be finalized here';
  end if;
  if v_media.status is distinct from 'uploading' then
    raise exception 'only uploading media can be finalized';
  end if;
  if v_media.declared_byte_size is null or v_media.declared_byte_size <= 0 then
    raise exception 'upload reservation is missing declared size';
  end if;
  if v_media.content_type is null or length(trim(v_media.content_type)) = 0 then
    raise exception 'upload reservation is missing content type';
  end if;
  if split_part(v_media.storage_path, '/', 1) is distinct from v_media.photographer_id::text then
    raise exception 'invalid storage path ownership';
  end if;

  select * into v_object
  from storage.objects
  where bucket_id = 'media-private'
    and name = v_media.storage_path;

  if not found then
    raise exception 'storage object missing; upload bytes before finalize';
  end if;

  v_size := coalesce(
    nullif(v_object.metadata->>'size', '')::bigint,
    nullif(v_object.metadata->>'contentLength', '')::bigint
  );
  v_mime := lower(coalesce(
    nullif(v_object.metadata->>'mimetype', ''),
    nullif(v_object.metadata->>'contentType', ''),
    ''
  ));

  if v_size is null or v_size <= 0 then
    raise exception 'storage object metadata is missing size';
  end if;
  if v_size is distinct from v_media.declared_byte_size then
    raise exception 'storage object size does not match declared_byte_size';
  end if;
  if v_mime is distinct from lower(v_media.content_type) then
    raise exception 'storage object MIME does not match content_type';
  end if;
  if v_mime not in (
    'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'
  ) then
    raise exception 'storage object MIME is not an allowed media type';
  end if;

  perform set_config('beachhero.finalizing_media_id', v_media.id::text, true);

  update public.media_assets
  set
    status = 'ready',
    checksum_sha256 = null,
    width_px = null,
    height_px = null,
    duration_seconds = null
  where id = v_media.id
    and status = 'uploading'
  returning * into v_media;

  if not found then
    raise exception 'could not finalize upload';
  end if;

  return v_media;
end;
$$;

revoke all on function public.finalize_media_upload(uuid) from public;
grant execute on function public.finalize_media_upload(uuid) to authenticated;

comment on function public.finalize_media_upload(uuid) is
  'Photographer-owned finalize: verifies media-private Storage object size/MIME against reservation, then marks ready.';

-- ---------------------------------------------------------------------------
-- Finalized private objects: owners cannot overwrite/delete bytes
-- ---------------------------------------------------------------------------

drop policy if exists media_private_photographer_update on storage.objects;
create policy media_private_photographer_update
  on storage.objects for update
  using (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
    and not exists (
      select 1
      from public.media_assets m
      where m.storage_bucket = 'media-private'
        and m.storage_path = name
        and m.status = 'ready'
    )
  )
  with check (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
    and not exists (
      select 1
      from public.media_assets m
      where m.storage_bucket = 'media-private'
        and m.storage_path = name
        and m.status = 'ready'
    )
  );

drop policy if exists media_private_photographer_delete on storage.objects;
create policy media_private_photographer_delete
  on storage.objects for delete
  using (
    bucket_id = 'media-private'
    and (
      public.is_moderator()
      or (
        auth.uid()::text = (storage.foldername(name))[1]
        and not exists (
          select 1
          from public.media_assets m
          where m.storage_bucket = 'media-private'
            and m.storage_path = name
            and m.status = 'ready'
        )
      )
    )
  );
