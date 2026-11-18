-- HERO-80: every supported path to `ready` or publication requires a trusted,
-- server-measured video duration of 20 seconds or less, bound to the exact
-- stored object version. Client metadata never counts.
--
-- Trust model
-- * Only the server (service_role) can write a measurement, through
--   record_video_duration_verification(). The server measures the stored bytes
--   itself (apps/web/src/lib/media/trusted-video-duration.ts).
-- * A measurement is bound to storage.objects (id, version, size). Supabase
--   Storage gives every upload or overwrite a new random `version` and serves
--   bytes by that version, so any replacement after measurement (owner upsert,
--   delete + re-upload, moderator rewrite) no longer matches.
-- * finalize_media_upload, publish_owned_media, a direct `ready` write by a
--   trusted role (trigger) and public_media_eligible all require a matching
--   binding for videos. Photos are unaffected.
--
-- Compatibility
-- * Forward-only and additive. No media row, publication receipt or Storage
--   object is rewritten or deleted.
-- * Videos that are publicly eligible when this runs keep that exact object
--   version through a `legacy_public` binding (no measured duration). That
--   keeps today's public state; it never satisfies finalize or publish, and
--   any replacement of those bytes ends their eligibility.
-- * Ready-but-unpublished historical videos stay ready and private; the Studio
--   publish action measures them before publication.
-- * Rollback: supabase/rollbacks/20261118200000_hero80_trusted_video_duration.down.sql
--   and docs/HERO80_TRUSTED_VIDEO_DURATION.md.
begin;
set local lock_timeout = '3s';

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'storage' and table_name = 'objects' and column_name = 'version'
  ) then
    raise exception 'HERO-80 requires storage.objects.version (Supabase Storage object versioning)';
  end if;
end $$;

create table public.media_video_duration_verifications (
  media_id uuid primary key references public.media_assets(id) on delete cascade,
  object_id uuid not null,
  object_version text,
  object_size bigint check (object_size is null or object_size > 0),
  duration_units bigint check (duration_units is null or duration_units > 0),
  duration_timescale bigint check (duration_timescale is null or duration_timescale > 0),
  source text not null check (source in ('server_measured', 'legacy_public')),
  verified_at timestamptz not null default now(),
  constraint media_video_duration_verifications_shape check (
    (source = 'server_measured'
      and object_size is not null
      and duration_units is not null
      and duration_timescale is not null
      and duration_units <= 20 * duration_timescale)
    or (source = 'legacy_public'
      and duration_units is null
      and duration_timescale is null)
  )
);
alter table public.media_video_duration_verifications enable row level security;
revoke all on public.media_video_duration_verifications from public, anon, authenticated, service_role;
comment on table public.media_video_duration_verifications is
  'HERO-80: trusted server-measured video duration bound to storage.objects (id, version, size). No client or service_role table access; written only by record_video_duration_verification().';

-- Size as Storage recorded it, or NULL when missing/malformed.
create function public.storage_object_size(p_metadata jsonb) returns bigint
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select case
    when coalesce(p_metadata->>'size', p_metadata->>'contentLength', '') ~ '^[0-9]{1,18}$'
    then coalesce(p_metadata->>'size', p_metadata->>'contentLength')::bigint
  end;
$$;
revoke all on function public.storage_object_size(jsonb) from public, anon, authenticated, service_role;

create function public.media_is_video(p_media_type public.media_type, p_content_type text) returns boolean
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select p_media_type is not distinct from 'video'::public.media_type
    or lower(coalesce(p_content_type, '')) like 'video/%';
$$;
revoke all on function public.media_is_video(public.media_type, text) from public, anon, authenticated, service_role;

-- True for non-videos. For videos: a binding exists for this media row and the
-- object currently stored at (bucket, path) has the same id, version and size.
-- p_measured_only excludes legacy_public bindings.
create function public.media_video_duration_trusted(
  p_media_id uuid,
  p_media_type public.media_type,
  p_content_type text,
  p_bucket text,
  p_path text,
  p_measured_only boolean
) returns boolean
language sql stable security definer set search_path = pg_catalog, public, storage, pg_temp as $$
  select case
    when not public.media_is_video(p_media_type, p_content_type) then true
    else exists (
      select 1
      from public.media_video_duration_verifications v
      join storage.objects o on o.id = v.object_id
      where v.media_id = p_media_id
        and o.bucket_id = p_bucket
        and o.name = p_path
        and o.version is not distinct from v.object_version
        and public.storage_object_size(o.metadata) is not distinct from v.object_size
        and (v.source = 'server_measured' or not p_measured_only)
    )
  end;
$$;
revoke all on function public.media_video_duration_trusted(uuid, public.media_type, text, text, text, boolean)
  from public, anon, authenticated, service_role;

-- Keep today's public videos public for their exact current bytes (see header).
-- Runs against the pre-HERO-80 eligibility definition.
insert into public.media_video_duration_verifications (media_id, object_id, object_version, object_size, source)
select m.id, o.id, o.version, public.storage_object_size(o.metadata), 'legacy_public'
from public.media_assets m
join storage.objects o on o.bucket_id = m.storage_bucket and o.name = m.storage_path
where public.media_is_video(m.media_type, m.content_type)
  and public.public_media_eligible(m.id)
on conflict (media_id) do nothing;

-- Server-only: the identity and location of the object currently stored for a
-- media row. The server reads it before and after downloading the bytes it
-- measures and downloads from exactly this (bucket_id, name), so the measured
-- bytes and the recorded identity always name the same object.
create function public.trusted_media_object_identity(p_media_id uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, public, storage, pg_temp as $$
  select jsonb_build_object(
    'object_id', o.id,
    'object_version', o.version,
    'object_size', public.storage_object_size(o.metadata),
    'bucket_id', o.bucket_id,
    'name', o.name
  )
  from public.media_assets m
  join storage.objects o on o.bucket_id = m.storage_bucket and o.name = m.storage_path
  where m.id = p_media_id;
$$;
revoke all on function public.trusted_media_object_identity(uuid) from public, anon, authenticated;
grant execute on function public.trusted_media_object_identity(uuid) to service_role;

-- Server-only: record a measurement for the exact object version measured.
-- Refuses > 20 s (exact rational: units <= 20 * timescale), a non-video, a
-- size mismatch, or an object that changed since the server read it.
create function public.record_video_duration_verification(
  p_media_id uuid,
  p_object_id uuid,
  p_object_version text,
  p_duration_units bigint,
  p_duration_timescale bigint
) returns void
language plpgsql security definer set search_path = pg_catalog, public, storage, pg_temp set lock_timeout = '3s' as $$
declare
  m public.media_assets%rowtype;
  o storage.objects%rowtype;
begin
  if p_duration_units is null or p_duration_timescale is null
     or p_duration_units <= 0 or p_duration_timescale <= 0 then
    raise exception 'a positive measured duration is required';
  end if;
  if p_duration_units > 20 * p_duration_timescale then
    raise exception 'measured video duration exceeds 20 seconds';
  end if;

  -- Same lock order as finalize/publish: media row, then Storage object.
  select * into m from public.media_assets where id = p_media_id for share;
  if not found then
    raise exception 'media not found';
  end if;
  if not public.media_is_video(m.media_type, m.content_type) then
    raise exception 'only videos carry a duration verification';
  end if;
  if m.status not in ('uploading', 'ready') or m.moderation_status not in ('pending', 'approved') then
    raise exception 'media is not eligible for duration verification';
  end if;

  select * into o from storage.objects
  where bucket_id = m.storage_bucket and name = m.storage_path
  for share;
  if not found or o.id is distinct from p_object_id or o.version is distinct from p_object_version then
    raise exception 'stored object changed since it was measured';
  end if;
  if public.storage_object_size(o.metadata) is null
     or public.storage_object_size(o.metadata) is distinct from m.declared_byte_size then
    raise exception 'stored object size does not match the reservation';
  end if;

  insert into public.media_video_duration_verifications as v (
    media_id, object_id, object_version, object_size, duration_units, duration_timescale, source, verified_at
  ) values (
    m.id, o.id, o.version, public.storage_object_size(o.metadata),
    p_duration_units, p_duration_timescale, 'server_measured', now()
  )
  on conflict (media_id) do update set
    object_id = excluded.object_id,
    object_version = excluded.object_version,
    object_size = excluded.object_size,
    duration_units = excluded.duration_units,
    duration_timescale = excluded.duration_timescale,
    source = excluded.source,
    verified_at = excluded.verified_at;
end $$;
revoke all on function public.record_video_duration_verification(uuid, uuid, text, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.record_video_duration_verification(uuid, uuid, text, bigint, bigint)
  to service_role;

-- finalize_media_upload: body of 20261114010100 plus (a) the Storage object
-- row is locked FOR SHARE so it cannot be replaced mid-finalize and (b) videos
-- need a server-measured binding to that exact object.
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
    and name = v_media.storage_path
  for share;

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

  -- HERO-80
  if not public.media_video_duration_trusted(
    v_media.id, v_media.media_type, v_media.content_type,
    'media-private', v_media.storage_path, true
  ) then
    raise exception 'trusted server-measured video duration is missing or stale';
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

-- publish_owned_media: body of 20261114010200 plus the HERO-80 binding check
-- against the Storage object row already locked FOR SHARE.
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
 -- HERO-80
 if not public.media_video_duration_trusted(m.id,m.media_type,m.content_type,m.storage_bucket,m.storage_path,true) then
  raise exception 'trusted server-measured video duration is missing or stale';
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

-- public_media_eligible: body of 20261111140000 plus the HERO-80 binding (a
-- legacy_public binding counts here so today's public videos stay public for
-- their exact current bytes). Gallery view and resolvers inherit this.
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
  and public.media_video_duration_trusted(m.id,m.media_type,m.content_type,m.storage_bucket,m.storage_path,false)
 );
$$;
revoke all on function public.public_media_eligible(uuid) from public;
grant execute on function public.public_media_eligible(uuid) to anon,authenticated,service_role;

-- Any role, including trusted reviewers and service_role, that writes a video
-- into `ready` or into approved+public needs a server-measured binding to the
-- object stored at the row's (bucket, path). Covers direct table writes that
-- skip finalize_media_upload / publish_owned_media.
create function public.media_assets_video_duration_guard() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,storage,pg_temp as $$
begin
 if not public.media_is_video(new.media_type, new.content_type) then return new; end if;
 if (new.status='ready' and (tg_op='INSERT' or old.status is distinct from 'ready'))
  or (new.visibility='public' and new.moderation_status='approved'
      and (tg_op='INSERT' or old.visibility is distinct from 'public' or old.moderation_status is distinct from 'approved')) then
  -- Lock the stored object first (same order as finalize/publish: media row,
  -- then object), so a concurrent overwrite or delete cannot commit between
  -- this check and the transition. The check below then reads the locked row.
  perform 1 from storage.objects
   where bucket_id=new.storage_bucket and name=new.storage_path
   for share;
  if not public.media_video_duration_trusted(new.id,new.media_type,new.content_type,new.storage_bucket,new.storage_path,true) then
   raise exception 'trusted server-measured video duration is missing or stale';
  end if;
 end if;
 return new;
end $$;
revoke all on function public.media_assets_video_duration_guard() from public, anon, authenticated, service_role;
create trigger media_assets_video_duration_guard
 before insert or update of status, visibility, moderation_status on public.media_assets
 for each row execute function public.media_assets_video_duration_guard();

commit;
