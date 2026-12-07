-- A passing measurement is private and applies only to the exact object
-- version. Existing publications do not depend on a verification row.
create table beachhero_private.clip_verifications (
  media_id uuid primary key references public.media(id) on delete cascade,
  object_id uuid not null,
  object_version text not null check (object_version <> ''),
  object_size integer not null check (object_size between 1 and 52428800),
  duration_ns bigint not null check (duration_ns between 1 and 20000000000)
);
revoke all on beachhero_private.clip_verifications from public, anon, authenticated;

create role beachhero_clip_verifier nologin nobypassrls;

create function beachhero_private.clip_object_for_verification(p_owner uuid, p_media uuid)
returns table (object_id uuid, object_version text, object_size integer, storage_path text, content_type text)
language sql stable security definer set search_path = '' as $$
  select o.id, o.version, (o.metadata->>'size')::integer, m.storage_path, m.content_type
  from public.media m
  join storage.objects o on o.bucket_id = 'media' and o.name = m.storage_path
  where m.id = p_media and m.owner_id = p_owner and m.kind = 'clip'
    and m.status = 'draft' and m.deleting_at is null and beachhero_private.account_active(p_owner)
    and nullif(o.version, '') is not null and (o.metadata->>'size')::bigint between 1 and 52428800
    and o.metadata->>'mimetype' = m.content_type;
$$;

create function beachhero_private.record_clip_verification(
  p_owner uuid, p_media uuid, p_object uuid, p_version text, p_size integer, p_duration_ns bigint
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_media public.media%rowtype;
begin
  if p_owner is null or p_duration_ns is null or p_duration_ns not between 1 and 20000000000 then
    return false;
  end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(p_owner));
  if not beachhero_private.account_active(p_owner) then return false; end if;

  select * into v_media from public.media where id = p_media for update;
  if not found or v_media.owner_id <> p_owner or v_media.kind <> 'clip'
      or v_media.status <> 'draft' or v_media.deleting_at is not null then return false; end if;

  perform 1 from storage.objects o
  where o.bucket_id = 'media' and o.name = v_media.storage_path and o.id = p_object
    and nullif(o.version, '') = p_version and (o.metadata->>'size')::bigint = p_size
    and p_size between 1 and 52428800 and o.metadata->>'mimetype' = v_media.content_type
  for share;
  if not found then return false; end if;

  insert into beachhero_private.clip_verifications
    values (p_media, p_object, p_version, p_size, p_duration_ns)
    on conflict (media_id) do update set object_id = excluded.object_id,
      object_version = excluded.object_version, object_size = excluded.object_size, duration_ns = excluded.duration_ns;
  return true;
end;
$$;

revoke all on function beachhero_private.clip_object_for_verification(uuid, uuid),
  beachhero_private.record_clip_verification(uuid, uuid, uuid, text, integer, bigint) from public, anon, authenticated;
grant usage on schema beachhero_private to beachhero_clip_verifier;
grant execute on function beachhero_private.clip_object_for_verification(uuid, uuid),
  beachhero_private.record_clip_verification(uuid, uuid, uuid, text, integer, bigint) to beachhero_clip_verifier;

-- The local prototype's existing app login is created by the preview bootstrap
-- on fresh stacks. Upgrade its membership here when it already exists.
do $$ begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'bh_better_auth_app') then
    grant beachhero_clip_verifier to bh_better_auth_app;
  end if;
end $$;

create or replace function public.publish_media(p_media_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_media public.media%rowtype;
  v_object uuid;
  v_version text;
  v_size bigint;
  v_mime text;
begin
  if v_uid is null then raise exception 'sign in required' using errcode = '28000'; end if;
  perform pg_catalog.pg_advisory_xact_lock_shared(public.media_owner_lock_key(v_uid));
  if not beachhero_private.account_active(v_uid) then
    raise exception 'active account required' using errcode = '28000';
  end if;

  select * into v_media from public.media where id = p_media_id for update;
  if not found or v_media.owner_id <> v_uid then
    raise exception 'media not found' using errcode = 'P0002';
  end if;

  if v_media.deleting_at is not null then
    raise exception 'media is being deleted' using errcode = '55000';
  elsif v_media.status = 'published' then
    return 'already_published';
  elsif v_media.status = 'hidden' then
    raise exception 'media was hidden by a moderator' using errcode = '42501';
  end if;

  select o.id, o.version, (o.metadata->>'size')::bigint, o.metadata->>'mimetype'
    into v_object, v_version, v_size, v_mime
    from storage.objects o
   where o.bucket_id = 'media' and o.name = v_media.storage_path
   for share;
  if not found then raise exception 'upload not found' using errcode = 'P0002'; end if;
  if v_mime is distinct from v_media.content_type then
    raise exception 'uploaded file type does not match' using errcode = '22023';
  end if;

  if v_media.kind = 'clip' and not exists (
    select 1 from beachhero_private.clip_verifications v
    where v.media_id = p_media_id and v.object_id = v_object and v.object_version = v_version
      and v.object_size = v_size
  ) then
    raise exception 'current clip verification required' using errcode = 'BH001';
  end if;

  update public.media set status = 'published', published_at = now(), byte_size = v_size
   where id = v_media.id;
  return 'published';
end;
$$;
