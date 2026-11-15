-- HERO-45: beach + beach-local capture date are required; exact capture time is
-- optional. media_assets.capture_taken_at was already nullable (init schema);
-- NULL means "time unknown" and must never be backfilled with midnight, now(),
-- or uploaded_at. This forward migration:
--   1. lets drop-linked media with an unknown time be published / mark the drop
--      capture-locked when beach + beach-local date match the drop. A KNOWN time
--      must still fall inside the drop window and on the beach-local date.
--   2. enforces, for newly written capture facts, that a known capture_taken_at
--      falls on capture_local_date in the beach's timezone.
-- No historical rows are rewritten. Ownership, drop locking, parent-first lock
-- order, NOWAIT and storage provenance checks are unchanged from
-- 20261111140000_owner_publication.sql.
-- DEPENDENCY (HERO-45 lane 1): must apply AFTER the lane-1 capability migration
-- that defines public.can_manage_own_media(). publish_owned_media below is the
-- lane-1 definition verbatim (including its can_manage_own_media() gate) with
-- only the drop capture predicate changed.
begin;
set local lock_timeout = '3s';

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
-- create or replace keeps existing ACLs; restate them defensively.
revoke all on function public.publish_owned_media(uuid) from public,anon,service_role;
grant execute on function public.publish_owned_media(uuid) to authenticated;

create or replace function public.media_assets_mark_drop_capture_locked()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
 -- A monotonic downscope/no-op must not require repairing historical capture
 -- facts. Neither a new review/approval grant nor a provenance rebind qualifies.
 if tg_op='UPDATE' then
  if new.surf_drop_id is not distinct from old.surf_drop_id
   and new.photographer_id is not distinct from old.photographer_id
   and new.beach_id is not distinct from old.beach_id
   and new.capture_taken_at is not distinct from old.capture_taken_at
   and new.capture_local_date is not distinct from old.capture_local_date
   and new.storage_path is not distinct from old.storage_path
   and new.storage_bucket is not distinct from old.storage_bucket
   and new.media_type is not distinct from old.media_type
   and new.content_type is not distinct from old.content_type
   and new.declared_byte_size is not distinct from old.declared_byte_size
   and new.status is not distinct from old.status
   and (old.visibility='public' or new.visibility='private')
   and (new.moderation_status is not distinct from old.moderation_status
     or old.moderation_status='approved'
     or (old.moderation_status='pending' and new.moderation_status in ('rejected','removed'))) then
   return new;
  end if;
 end if;
 if new.surf_drop_id is null or new.status='removed' or new.moderation_status in ('rejected','removed')
 or (new.visibility<>'public' and new.moderation_status<>'approved') then return new; end if;
 -- HERO-45: unknown time (NULL) qualifies on beach + date match; a known time
 -- must still be inside [capture_start_at, capture_end_at).
 update public.surf_drops d set capture_locked_at=coalesce(d.capture_locked_at,now())
 where d.id=new.surf_drop_id and d.photographer_id=new.photographer_id
 and d.beach_id=new.beach_id and d.capture_local_date=new.capture_local_date
 and d.status='ready'
 and (new.capture_taken_at is null
  or (new.capture_taken_at>=d.capture_start_at and new.capture_taken_at<d.capture_end_at));
 if not found then raise exception 'linked drop owner/capture facts invalid for public review'; end if;
 return new;
end $$;
revoke all on function public.media_assets_mark_drop_capture_locked() from public,anon,authenticated,service_role;

-- Known capture time must land on capture_local_date in the beach timezone.
-- Only evaluated when capture facts are written, so untouched historical rows
-- are never re-validated or rewritten.
create or replace function public.media_assets_capture_local_date_consistent()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare tz text;
begin
 if new.capture_taken_at is null then return new; end if;
 if tg_op='UPDATE'
  and new.capture_taken_at is not distinct from old.capture_taken_at
  and new.capture_local_date is not distinct from old.capture_local_date
  and new.beach_id is not distinct from old.beach_id then
  return new;
 end if;
 select b.timezone into tz from public.beaches b where b.id=new.beach_id;
 if tz is null or (new.capture_taken_at at time zone tz)::date is distinct from new.capture_local_date then
  raise exception 'capture time must fall on the beach-local capture date';
 end if;
 return new;
end $$;
revoke all on function public.media_assets_capture_local_date_consistent() from public,anon,authenticated,service_role;
drop trigger if exists media_assets_capture_local_date_consistent on public.media_assets;
create trigger media_assets_capture_local_date_consistent
 before insert or update of capture_taken_at, capture_local_date, beach_id on public.media_assets
 for each row execute function public.media_assets_capture_local_date_consistent();

comment on column public.media_assets.capture_taken_at is
 'Optional exact capture instant (HERO-45). NULL = time unknown; never backfilled from midnight, now() or uploaded_at. capture_local_date (beach-local) is required.';
commit;
