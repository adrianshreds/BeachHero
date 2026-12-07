-- Object-file flows for the local file store (src/lib/storage, src/lib/media).
--
-- A stored file has one storage.objects row: id = the file's name on disk,
-- version = id, metadata {size, mimetype, eTag}. The application writes the row
-- after the bytes are durable and removes it after the bytes are gone. These
-- functions give the delete and hide flows the object ids they act on, so no
-- file path or database path is ever joined into a filesystem path. Every
-- function re-checks the actor; none returns an owner id or a path.

-- Delete: the owner of an item being deleted gets its files (original(s) and the
-- public copy, including an uncommitted one).
create function public.media_files_for_deletion(p_media_id uuid)
returns table (kind text, object_id uuid)
language sql stable security definer set search_path = '' as $$
  select 'original'::text, o.id
    from public.media m
    join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
   where m.id = p_media_id and m.owner_id = auth.uid() and m.deleting_at is not null
     and beachhero_private.account_active(auth.uid())
  union all
  select 'rendition'::text, o.id
    from public.media m
    join beachhero_private.media_renditions r on r.media_id = m.id
    join storage.objects o on o.bucket_id = 'media' and (o.id = r.object_id or o.name = r.storage_path)
   where m.id = p_media_id and m.owner_id = auth.uid() and m.deleting_at is not null
     and beachhero_private.account_active(auth.uid());
$$;

-- Delete: forget one file once its bytes are gone. Only a file that belongs to
-- the item may be released, and only for the owner of an item being deleted.
create function public.confirm_media_file_removed(p_media_id uuid, p_object_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_removed integer;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '28000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '42501';
  end if;
  perform 1 from public.media m where m.id = p_media_id and m.owner_id = v_uid and m.deleting_at is not null;
  if not found then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  delete from storage.objects o
   where o.id = p_object_id and o.bucket_id = 'media'
     and (o.name in (select m.storage_path from public.media m where m.id = p_media_id
                     union select m.quarantine_path from public.media m where m.id = p_media_id
                     union select r.storage_path from beachhero_private.media_renditions r where r.media_id = p_media_id)
          or o.id in (select r.object_id from beachhero_private.media_renditions r where r.media_id = p_media_id));
  get diagnostics v_removed = row_count;
  return case when v_removed > 0 then 'removed' else 'absent' end;
end;
$$;

-- Hide: the moderator gets the files of a hidden item, to move out of service.
create function public.hidden_media_files(p_media_id uuid)
returns table (kind text, object_id uuid)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  return query
    select 'original'::text, o.id
      from public.media m
      join storage.objects o on o.bucket_id = 'media' and o.name in (m.storage_path, m.quarantine_path)
     where m.id = p_media_id and m.status = 'hidden' and m.deleting_at is null
    union all
    select 'rendition'::text, o.id
      from public.media m
      join beachhero_private.media_renditions r on r.media_id = m.id
      join storage.objects o on o.bucket_id = 'media' and (o.id = r.object_id or o.name = r.storage_path)
     where m.id = p_media_id and m.status = 'hidden' and m.deleting_at is null;
end;
$$;

-- Hide: the database is the authority. Once the files were moved, the original's
-- row takes its quarantine name and the item points at it. Idempotent.
create or replace function public.finish_hidden_media_relocation(p_media_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'moderator only' using errcode = '42501';
  end if;
  select * into v_media from public.media where id = p_media_id for update;
  if not found then
    raise exception 'media not found' using errcode = 'P0002';
  end if;
  if v_media.status <> 'hidden' or v_media.quarantine_path is null then
    raise exception 'media is not hidden' using errcode = '22023';
  end if;
  if v_media.storage_path = v_media.quarantine_path then
    return 'already_revoked';
  end if;
  if exists (
    select 1 from storage.objects o
     where o.bucket_id = 'media' and o.name = v_media.quarantine_path
       and o.id is distinct from v_media.quarantine_object_id
  ) then
    raise exception 'an unexpected file is at the quarantine path' using errcode = '55000';
  end if;
  update storage.objects set name = v_media.quarantine_path
   where bucket_id = 'media' and name = v_media.storage_path
     and id is not distinct from v_media.quarantine_object_id;
  update public.media set storage_path = quarantine_path where id = p_media_id;
  return 'revoked';
end;
$$;

revoke all on function public.media_files_for_deletion(uuid), public.confirm_media_file_removed(uuid, uuid),
  public.hidden_media_files(uuid) from public, anon, authenticated;
grant execute on function public.media_files_for_deletion(uuid), public.confirm_media_file_removed(uuid, uuid),
  public.hidden_media_files(uuid) to authenticated;
