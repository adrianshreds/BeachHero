-- Private, immutable originals and separate app-verified public renditions.
-- Existing publications keep their IDs and dates. Their bytes stay private
-- until a new rendition has actually been prepared from the exact original.
update storage.buckets set file_size_limit = 150000000 where id = 'media';

create table beachhero_private.media_renditions (
  media_id uuid primary key references public.media(id) on delete cascade,
  storage_path text not null unique,
  content_type text not null check (content_type in ('image/webp', 'video/mp4')),
  object_id uuid,
  revision text,
  byte_size bigint,
  check (
    (object_id is null and revision is null and byte_size is null) or
    (object_id is not null and revision is not null and byte_size is not null
      and byte_size between 1 and 150000000)
  )
);
alter table beachhero_private.media_renditions enable row level security;
revoke all on beachhero_private.media_renditions from public, anon, authenticated, beachhero_media_reader;

create function beachhero_private.valid_media_object(
  p_kind text, p_content_type text, p_metadata jsonb
) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(
    p_metadata->>'mimetype' = p_content_type and
    case when coalesce(p_metadata->>'size', p_metadata->>'contentLength') ~ '^[0-9]{1,9}$'
      then coalesce(p_metadata->>'size', p_metadata->>'contentLength')::bigint between 1
        and case when p_kind = 'clip' then 150000000 else 52428800 end
      else false end, false);
$$;
revoke all on function beachhero_private.valid_media_object(text, text, jsonb) from public, anon, authenticated;

-- No employee/service-role API token is issued to the app. The app issues short-lived
-- credentials for one exact original or rendition path after validation. Storage
-- checks access before reading the body and again with the stored object metadata.
create function public.media_ingress_allowed(p_name text, p_metadata jsonb)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
  v_rendition beachhero_private.media_renditions%rowtype;
begin
  if v_uid is null then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then return false; end if;

  if auth.jwt()->>'rendition_path' = p_name then
    select * into v_rendition from beachhero_private.media_renditions
      where storage_path = p_name and object_id is null;
    if not found then return false; end if;
    select * into v_media from public.media where id = v_rendition.media_id for share;
    return found and v_media.owner_id = v_uid and v_media.status in ('draft', 'published')
      and v_media.deleting_at is null
      and (beachhero_private.valid_media_object(v_media.kind, v_rendition.content_type, p_metadata));
  end if;

  if auth.jwt()->>'upload_path' is distinct from p_name then return false; end if;
  select * into v_media from public.media
    where storage_path = p_name and owner_id = v_uid
      and status = 'draft' and deleting_at is null for share;
  return found
    and (beachhero_private.valid_media_object(v_media.kind, v_media.content_type, p_metadata));
end;
$$;
revoke all on function public.media_ingress_allowed(text, jsonb) from public, anon, authenticated;
grant execute on function public.media_ingress_allowed(text, jsonb) to authenticated;
alter policy media_objects_insert_own_draft on storage.objects
  with check (bucket_id = 'media' and public.media_ingress_allowed(name, metadata));

-- Existing authenticated GETs for drafts and private moderation remain available.
-- A regular account never gets the raw bytes of an already published upload.
create or replace function public.media_object_readable(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.media m
    where m.deleting_at is null and (
      (m.storage_path = p_name and m.owner_id = auth.uid()
        and (m.status = 'draft' or (m.status = 'published' and auth.jwt()->>'publication_source' = p_name)))
      or (m.status = 'hidden' and public.is_moderator() and p_name in (m.storage_path, m.quarantine_path))
      or (m.status = 'draft' and public.is_moderator() and m.storage_path = p_name)
    )
  );
$$;

create function public.published_media_rendition(p_media_id uuid)
returns table (storage_path text, content_type text, byte_size bigint, revision text)
language sql stable security definer set search_path = '' as $$
  select r.storage_path, r.content_type, r.byte_size, r.revision
    from beachhero_private.media_renditions r
    join public.media m on m.id = r.media_id
    join storage.objects o on o.bucket_id = 'media' and o.name = r.storage_path
      and o.id = r.object_id and o.version = r.revision
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
    where r.media_id = p_media_id and m.status = 'published' and m.deleting_at is null
      and beachhero_private.valid_media_object(m.kind, r.content_type, o.metadata)
      and (o.metadata->>'size')::bigint = r.byte_size;
$$;
revoke all on function public.published_media_rendition(uuid) from public, anon, authenticated;
grant execute on function public.published_media_rendition(uuid) to beachhero_media_reader;

create or replace function public.media_delivery_path_is_published(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from beachhero_private.media_renditions r
    cross join lateral public.published_media_rendition(r.media_id) visible
    where r.storage_path = p_name and visible.storage_path = p_name
  );
$$;

create function beachhero_private.publication_source(p_owner uuid, p_media uuid)
returns table (
  object_id uuid, object_version text, object_size integer, storage_path text,
  content_type text, object_etag text, kind text
)
language sql stable security definer set search_path = '' as $$
  select o.id, o.version, (o.metadata->>'size')::integer, m.storage_path, m.content_type,
    o.metadata->>'eTag', m.kind
  from public.media m
  join storage.objects o on o.bucket_id = 'media' and o.name = m.storage_path and o.archived_at is null
  where m.id = p_media and m.owner_id = p_owner and m.status in ('draft', 'published')
    and m.deleting_at is null and beachhero_private.account_active(p_owner)
    and nullif(o.version, '') is not null and not coalesce(o.is_delete_marker, false)
    and beachhero_private.valid_media_object(m.kind, m.content_type, o.metadata)
    and length(o.metadata->>'eTag') between 1 and 130;
$$;

create function beachhero_private.reserve_media_rendition(p_owner uuid, p_media uuid)
returns table (storage_path text, content_type text, ready boolean, has_object boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
  v_path text;
  v_type text;
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(p_owner));
  if not beachhero_private.account_active(p_owner) then return; end if;
  select * into v_media from public.media where id = p_media and owner_id = p_owner
    and deleting_at is null and status in ('draft', 'published') for update;
  if not found then return; end if;

  v_path := p_owner::text || '/rendition-' || gen_random_uuid()::text ||
    case when v_media.kind = 'clip' then '.mp4' else '.webp' end;
  v_type := case when v_media.kind = 'clip' then 'video/mp4' else 'image/webp' end;
  insert into beachhero_private.media_renditions (media_id, storage_path, content_type)
    values (p_media, v_path, v_type) on conflict (media_id) do nothing;
  -- If an operator removed or replaced a ready object, stop serving it
  -- and let the same owner request regenerate the copy.
  update beachhero_private.media_renditions r set object_id = null, revision = null, byte_size = null
    where r.media_id = p_media and r.object_id is not null
      and not exists (select 1 from public.published_media_rendition(p_media));
  return query select r.storage_path, r.content_type, r.object_id is not null,
    exists (select 1 from storage.objects o where o.bucket_id = 'media' and o.name = r.storage_path)
    from beachhero_private.media_renditions r where r.media_id = p_media;
end;
$$;

create function beachhero_private.finish_media_publication(
  p_owner uuid, p_media uuid, p_source uuid, p_version text, p_etag text, p_size integer,
  p_output uuid, p_output_size integer, p_duration_ns bigint
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
  v_rendition beachhero_private.media_renditions%rowtype;
  v_revision text;
  v_result text;
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(p_owner));
  if not beachhero_private.account_active(p_owner) then return null; end if;
  select * into v_media from public.media where id = p_media and owner_id = p_owner
    and deleting_at is null and status in ('draft', 'published') for update;
  if not found then return null; end if;

  select * into v_rendition from beachhero_private.media_renditions where media_id = p_media for update;
  if not found then return null; end if;
  if v_rendition.object_id is not null then
    return case when v_media.status = 'published' then 'already_published' else null end;
  end if;
  if v_media.kind = 'clip' and (p_duration_ns is null or p_duration_ns not between 1 and 20000000000) then
    return null;
  end if;

  perform 1 from storage.objects o
    where o.bucket_id = 'media' and o.name = v_media.storage_path
      and o.id = p_source and o.version = p_version and o.metadata->>'eTag' = p_etag
      and (o.metadata->>'size')::bigint = p_size
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
      and beachhero_private.valid_media_object(v_media.kind, v_media.content_type, o.metadata)
    for share;
  if not found then return null; end if;

  select o.version into v_revision from storage.objects o
    where o.bucket_id = 'media' and o.name = v_rendition.storage_path
      and o.id = p_output and nullif(o.version, '') is not null
      and (o.metadata->>'size')::bigint = p_output_size
      and o.archived_at is null and not coalesce(o.is_delete_marker, false)
      and beachhero_private.valid_media_object(v_media.kind, v_rendition.content_type, o.metadata)
    for share;
  if not found then return null; end if;

  update beachhero_private.media_renditions set object_id = p_output, revision = v_revision,
    byte_size = p_output_size where media_id = p_media;
  v_result := case when v_media.status = 'published' then 'already_published' else 'published' end;
  update public.media set status = 'published', published_at = coalesce(published_at, now()),
    byte_size = p_size where id = p_media;
  return v_result;
end;
$$;
revoke all on function beachhero_private.publication_source(uuid, uuid),
  beachhero_private.reserve_media_rendition(uuid, uuid),
  beachhero_private.finish_media_publication(uuid, uuid, uuid, text, text, integer, uuid, integer, bigint)
  from public, anon, authenticated;
grant execute on function beachhero_private.publication_source(uuid, uuid),
  beachhero_private.reserve_media_rendition(uuid, uuid),
  beachhero_private.finish_media_publication(uuid, uuid, uuid, text, text, integer, uuid, integer, bigint)
  to beachhero_clip_verifier;

create or replace function public.publish_media(p_media_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
  v_metadata jsonb;
begin
  if v_uid is null then raise exception 'sign in required' using errcode = '28000'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '28000';
  end if;
  select * into v_media from public.media where id = p_media_id and owner_id = v_uid for update;
  if not found then raise exception 'media not found' using errcode = 'P0002'; end if;
  if v_media.deleting_at is not null then
    raise exception 'media is being deleted' using errcode = '55000';
  elsif v_media.status = 'hidden' then
    raise exception 'media was hidden by a moderator' using errcode = '42501';
  end if;
  if exists (select 1 from public.published_media_rendition(p_media_id)) then return 'already_published'; end if;
  select o.metadata into v_metadata from storage.objects o
    where o.bucket_id = 'media' and o.name = v_media.storage_path
      and o.archived_at is null and not coalesce(o.is_delete_marker, false);
  if not found then raise exception 'upload not found' using errcode = 'P0002'; end if;
  if v_metadata->>'mimetype' is distinct from v_media.content_type then
    raise exception 'uploaded file type does not match' using errcode = '22023';
  end if;
  if not beachhero_private.valid_media_object(v_media.kind, v_media.content_type, v_metadata) then
    raise exception 'uploaded file is outside the allowed size' using errcode = 'BH002';
  end if;
  raise exception 'a verified public rendition is required' using errcode = 'BH001';
end;
$$;

create function public.my_ready_media_renditions()
returns table (media_id uuid) language sql stable security definer set search_path = '' as $$
  select m.id from public.media m
    cross join lateral public.published_media_rendition(m.id) r
    where m.owner_id = auth.uid() and beachhero_private.account_active(auth.uid());
$$;
revoke all on function public.my_ready_media_renditions() from public, anon, authenticated;
grant execute on function public.my_ready_media_renditions() to authenticated;

create function public.media_rendition_for_deletion(p_media_id uuid)
returns text language sql stable security definer set search_path = '' as $$
  select r.storage_path from beachhero_private.media_renditions r
    join public.media m on m.id = r.media_id
    where m.id = p_media_id and m.owner_id = auth.uid() and m.deleting_at is not null
      and beachhero_private.account_active(auth.uid());
$$;
revoke all on function public.media_rendition_for_deletion(uuid) from public, anon, authenticated;
grant execute on function public.media_rendition_for_deletion(uuid) to authenticated;

-- Authorized owner deletion, plus worker recovery of an uncommitted upload.
create function public.media_rendition_deletable(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from beachhero_private.media_renditions r join public.media m on m.id = r.media_id
    where r.storage_path = p_name and m.owner_id = auth.uid()
      and (m.deleting_at is not null or (r.object_id is null and auth.jwt()->>'rendition_path' = p_name))
      and beachhero_private.account_active(auth.uid())
  );
$$;
revoke all on function public.media_rendition_deletable(text) from public, anon, authenticated;
grant execute on function public.media_rendition_deletable(text) to authenticated;
create policy media_renditions_delete on storage.objects for delete to authenticated
  using (bucket_id = 'media' and public.media_rendition_deletable(name));
create policy media_renditions_select_for_delete on storage.objects for select to authenticated
  using (bucket_id = 'media' and storage.allow_any_operation(array['object.delete', 'object.delete_many'])
    and public.media_rendition_deletable(name));

-- Retain the existing deletion return type for callers and require both files
-- to be gone before dropping the row and its private rendition reservation.
create or replace function public.finish_media_deletion(p_media_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '42501';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found then
    return 'already_deleted';
  end if;
  if v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.deleting_at is null then
    raise exception 'deletion was not started' using errcode = '55000';
  end if;
  if exists (
    select 1 from storage.objects o
    where o.bucket_id = 'media'
      and (o.name = v_media.storage_path or o.name = v_media.quarantine_path or
        o.name = (select r.storage_path from beachhero_private.media_renditions r where r.media_id = p_media_id))
  ) then
    raise exception 'the stored file still exists' using errcode = '55000';
  end if;
  delete from public.media where id = p_media_id;
  return 'deleted';
end;
$$;
