-- HERO-45: single normal account may upload and manage its OWN media.
--
-- Forward-only, source-only migration (not executed by this lane).
-- * Adds public.can_manage_own_media(): any signed-in, non-anonymous account
--   that has a profile row. It grants no role, no moderator power and no
--   service-role access, and it does not check or replace ownership.
-- * Swaps ONLY the has_role('photographer') gate for that capability on the
--   effective own-media objects. Ownership predicates (photographer_id =
--   auth.uid(), storage folder = auth.uid()) and moderator branches are kept
--   verbatim; bodies are copied from their latest prior definitions:
--     storage policy media_private_photographer_write  (20261101172200)
--     policy media_assets_owner_insert                  (20261101172800)
--     policy media_assets_owner_update                  (20261101172400)
--     policy surf_drops_owner_all                       (20261101172100)
--     function finalize_media_upload                    (20261101172800)
--     function publish_owned_media                      (20261111140000)
-- * Deliberately unchanged (isolated product choices / history):
--   referral_tokens_owner_all and retired identity-claim objects keep the
--   photographer role; surfer discovery keeps has_role('surfer');
--   user_roles, app_role, has_role(), is_moderator(), profiles.primary_role,
--   profiles_public and all historical rows are untouched. Policy names keep
--   their historical "photographer" wording for compatibility.
-- * create or replace function preserves existing owners/grants
--   (finalize: authenticated; publish: authenticated only).

create or replace function public.can_manage_own_media()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select auth.uid() is not null
    and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    and exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
    );
$$;

revoke all on function public.can_manage_own_media() from public;
grant execute on function public.can_manage_own_media() to anon, authenticated;

-- Storage: private originals, own folder only.
drop policy if exists media_private_photographer_write on storage.objects;
create policy media_private_photographer_write
  on storage.objects for insert
  with check (
    bucket_id = 'media-private'
    and auth.uid()::text = (storage.foldername(name))[1]
    and public.can_manage_own_media()
  );

-- Media rows: owner-scoped insert/update (moderator branches unchanged).
drop policy if exists media_assets_owner_insert on public.media_assets;
create policy media_assets_owner_insert
  on public.media_assets for insert
  with check (
    public.is_moderator()
    or (
      photographer_id = auth.uid()
      and public.can_manage_own_media()
      and storage_bucket = 'media-private'
      and moderation_status = 'pending'
      and status = 'uploading'
      and declared_byte_size is not null
      and declared_byte_size > 0
      and content_type is not null
    )
  );

drop policy if exists media_assets_owner_update on public.media_assets;
create policy media_assets_owner_update
  on public.media_assets for update
  using (photographer_id = auth.uid() or public.is_moderator())
  with check (
    public.is_moderator()
    or (
      photographer_id = auth.uid()
      and public.can_manage_own_media()
    )
  );

-- Existing Surf Drops used by existing single/bulk upload; no new Drop features.
drop policy if exists surf_drops_owner_all on public.surf_drops;
create policy surf_drops_owner_all
  on public.surf_drops for all
  using (photographer_id = auth.uid() or public.is_moderator())
  with check (
    (photographer_id = auth.uid() and public.can_manage_own_media())
    or public.is_moderator()
  );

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
 if initial_drop is not null and (d.status<>'ready' or d.beach_id is distinct from m.beach_id
  or d.capture_local_date is distinct from m.capture_local_date or m.capture_taken_at is null
  or m.capture_taken_at<d.capture_start_at or m.capture_taken_at>=d.capture_end_at
  or exists(select 1 from public.beaches b where b.id=m.beach_id and (m.capture_taken_at at time zone b.timezone)::date is distinct from m.capture_local_date)) then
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
