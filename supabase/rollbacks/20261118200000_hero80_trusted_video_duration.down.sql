-- HERO-80 rollback (manual, NOT a migration; the Supabase CLI does not read
-- this folder). Reverses supabase/migrations/20261118200000_hero80_trusted_video_duration.sql.
-- Run only as a deliberate release decision, after the app is back on a build
-- that does not need the HERO-80 functions (any HERO-80 build also works: it
-- falls back to the HERO-43 app-path check when the functions are missing).
--
-- Effect: restores the exact pre-HERO-80 bodies of finalize_media_upload
-- (20261114010100), publish_owned_media (20261114010200) and
-- public_media_eligible (20261111140000), drops the trigger and the HERO-80
-- functions, and drops the verification table. No media row, publication
-- receipt or Storage object is touched. After rollback, direct finalize /
-- publish RPCs no longer require a server-measured duration (the HERO-43
-- known gap returns), and legacy-public videos keep their pre-HERO-80
-- eligibility.
--
-- The table holds only derived data (a measurement can be re-taken from the
-- stored bytes), so dropping it loses nothing that cannot be rebuilt. To keep
-- it for audit, comment out the final DROP TABLE.
begin;
set local lock_timeout = '3s';

drop trigger if exists media_assets_video_duration_guard on public.media_assets;
drop function if exists public.media_assets_video_duration_guard();

-- Pre-HERO-80 body, verbatim from 20261114010100_single_account_media_capability.sql.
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
  if not public.can_manage_own_media() and not public.is_moderator() then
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

-- Pre-HERO-80 body, verbatim from 20261114010200_optional_capture_time.sql.
create or replace function public.publish_owned_media(p_media_id uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,storage,pg_temp set lock_timeout='3s' as $$
declare m public.media_assets%rowtype; o storage.objects%rowtype; d public.surf_drops%rowtype; initial_drop uuid; result uuid;
begin
 if auth.uid() is null or not public.can_manage_own_media() then raise exception 'photographer authentication required'; end if;
 -- Parent first, then SHARE fences non-key provenance through receipt creation.
 -- NOWAIT rejects reverse media -> parent writers instead of waiting in a cycle.
 select surf_drop_id into initial_drop from public.media_assets where id=p_media_id and photographer_id=auth.uid();
 if initial_drop is not null then
  select * into d from public.surf_drops where id=initial_drop and photographer_id=auth.uid() for no key update;
  if not found then raise exception 'linked drop not found for your account'; end if;
 end if;
 select * into m from public.media_assets where id=p_media_id and photographer_id=auth.uid() for share nowait;
 if not found or m.photographer_id is distinct from auth.uid() then raise exception 'media not found for your account'; end if;
 if m.surf_drop_id is distinct from initial_drop then raise exception 'linked drop changed; retry publication'; end if;
 -- HERO-45: unknown time (NULL) is allowed when beach + beach-local date match;
 -- a known time must still be inside the window and on the beach-local date.
 if initial_drop is not null and (d.status<>'ready' or d.beach_id is distinct from m.beach_id
  or d.capture_local_date is distinct from m.capture_local_date
  or (m.capture_taken_at is not null and (
   m.capture_taken_at<d.capture_start_at or m.capture_taken_at>=d.capture_end_at
   or exists(select 1 from public.beaches b where b.id=m.beach_id and (m.capture_taken_at at time zone b.timezone)::date is distinct from m.capture_local_date)))) then
  raise exception 'linked drop capture facts do not match media';
 end if;
 if m.status<>'ready' or m.moderation_status not in ('pending','approved') then raise exception 'media is not publishable'; end if;
 if m.storage_bucket='media-public' and public.public_media_eligible(m.id) then return m.id; end if;
 if m.storage_bucket<>'media-private' or split_part(m.storage_path,'/',1)<>auth.uid()::text then raise exception 'invalid owner storage provenance'; end if;
 select * into o from storage.objects where bucket_id=m.storage_bucket and name=m.storage_path for share;
 if not found or m.declared_byte_size is null or m.declared_byte_size<=0
 or coalesce(o.metadata->>'size',o.metadata->>'contentLength','') !~ '^[0-9]{1,18}$'
 or coalesce(o.metadata->>'size',o.metadata->>'contentLength')::bigint is distinct from m.declared_byte_size
 or lower(coalesce(o.metadata->>'mimetype',o.metadata->>'contentType','')) is distinct from lower(m.content_type)
 or lower(m.content_type) not in ('image/jpeg','image/png','image/webp','video/mp4','video/quicktime') then
  raise exception 'finalized live object size/MIME required';
 end if;
 if not exists(select 1 from public.beaches where id=m.beach_id and is_public) then raise exception 'public beach required'; end if;
 insert into public.owner_media_publications(media_id,object_id,published_at) values(m.id,o.id,now())
 on conflict(media_id) do update set withdrawn_at=null
 where not owner_media_publications.blocked and owner_media_publications.object_id=excluded.object_id
 returning media_id into result;
 if result is null then raise exception 'publication blocked; upload a new media asset'; end if;
 if m.surf_drop_id is not null then
  update public.surf_drops set capture_locked_at=coalesce(capture_locked_at,now()) where id=initial_drop and photographer_id=auth.uid();
 end if;
 return result;
end $$;
revoke all on function public.publish_owned_media(uuid) from public,anon,service_role;
grant execute on function public.publish_owned_media(uuid) to authenticated;

-- Pre-HERO-80 body, verbatim from 20261111140000_owner_publication.sql.
create or replace function public.public_media_eligible(p_media_id uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public,storage,pg_temp as $$
 select exists (
  select 1 from public.media_assets m join public.beaches b on b.id=m.beach_id
  left join storage.objects o on o.bucket_id=m.storage_bucket and o.name=m.storage_path
  where m.id=p_media_id and b.is_public and m.status='ready'
  and m.moderation_status in ('pending','approved')
  and ((m.visibility='public' and m.moderation_status='approved' and m.storage_bucket='media-public')
    or (m.storage_bucket='media-private' and m.declared_byte_size>0
  and case when coalesce(o.metadata->>'size',o.metadata->>'contentLength','') ~ '^[0-9]{1,18}$'
       then coalesce(o.metadata->>'size',o.metadata->>'contentLength')::bigint end=m.declared_byte_size
  and lower(coalesce(o.metadata->>'mimetype',o.metadata->>'contentType',''))=lower(m.content_type)
  and lower(m.content_type) in ('image/jpeg','image/png','image/webp','video/mp4','video/quicktime')
  and exists(
     select 1 from public.owner_media_publications p where p.media_id=m.id
      and p.object_id=o.id and p.published_at is not null and p.withdrawn_at is null and not p.blocked)))
 );
$$;
revoke all on function public.public_media_eligible(uuid) from public;
grant execute on function public.public_media_eligible(uuid) to anon,authenticated,service_role;

drop function if exists public.record_video_duration_verification(uuid, uuid, text, bigint, bigint);
drop function if exists public.trusted_media_object_identity(uuid);
drop function if exists public.media_video_duration_trusted(uuid, public.media_type, text, text, text, boolean);
drop function if exists public.media_is_video(public.media_type, text);
drop function if exists public.storage_object_size(jsonb);
drop table if exists public.media_video_duration_verifications;

notify pgrst, 'reload schema';
commit;
