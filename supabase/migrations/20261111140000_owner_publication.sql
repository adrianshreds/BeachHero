-- Explicit owner publication; no historical publication, approval fabrication or Storage DML.
begin;
set local lock_timeout = '3s';
create table public.owner_media_publications (
 media_id uuid primary key references public.media_assets(id) on delete cascade,
 object_id uuid,
 published_at timestamptz,
 withdrawn_at timestamptz,
 blocked boolean not null default false,
 check (blocked or (object_id is not null and published_at is not null))
);
alter table public.owner_media_publications enable row level security;
revoke all on public.owner_media_publications from public,anon,authenticated,service_role;
grant select on public.owner_media_publications to authenticated;
create policy owner_publication_read on public.owner_media_publications for select to authenticated
 using (exists(select 1 from public.media_assets m where m.id=media_id and m.photographer_id=auth.uid()));

create function public.public_media_eligible(p_media_id uuid) returns boolean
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

create function public.publish_owned_media(p_media_id uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,storage,pg_temp set lock_timeout='3s' as $$
declare m public.media_assets%rowtype; o storage.objects%rowtype; d public.surf_drops%rowtype; initial_drop uuid; result uuid;
begin
 if auth.uid() is null or not public.has_role('photographer') then raise exception 'photographer authentication required'; end if;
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
revoke all on function public.publish_owned_media(uuid) from public,anon,service_role;
grant execute on function public.publish_owned_media(uuid) to authenticated;

create function public.withdraw_owned_media_publication(p_media_id uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,pg_temp set lock_timeout='3s' as $$
declare m public.media_assets%rowtype;
begin
 if auth.uid() is null then raise exception 'authentication required'; end if;
 select * into m from public.media_assets where id=p_media_id for update;
 if not found or m.photographer_id is distinct from auth.uid() then raise exception 'media not found for your account'; end if;
 update public.owner_media_publications set withdrawn_at=coalesce(withdrawn_at,now()) where media_id=m.id;
 return m.id;
end $$;
revoke all on function public.withdraw_owned_media_publication(uuid) from public,anon,service_role;
grant execute on function public.withdraw_owned_media_publication(uuid) to authenticated;

create function public.owner_publication_block_on_unavailable() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare deny boolean;
begin
 deny := new.status='removed' or new.moderation_status not in ('pending','approved');
 if tg_op='UPDATE' then
  deny := deny or old.status='removed' or old.moderation_status not in ('pending','approved')
   or new.storage_path is distinct from old.storage_path or new.storage_bucket is distinct from old.storage_bucket
   or new.photographer_id is distinct from old.photographer_id
   or (old.status='ready' and new.status<>'ready');
 end if;
 if deny then
  insert into public.owner_media_publications(media_id,blocked,withdrawn_at) values(new.id,true,now())
  on conflict(media_id) do update set blocked=true,withdrawn_at=coalesce(owner_media_publications.withdrawn_at,now());
 end if;
 return new;
end $$;
revoke all on function public.owner_publication_block_on_unavailable() from public,anon,authenticated,service_role;
create trigger owner_publication_block_on_unavailable after insert or update on public.media_assets
 for each row execute function public.owner_publication_block_on_unavailable();

create or replace view public.media_public_gallery with(security_invoker=false) as
select m.id,m.beach_id,b.slug as beach_slug,b.name as beach_name,
 coalesce(nullif(btrim(p.display_name),''),'BeachHero member') as photographer_display_name,
 m.media_type,m.capture_local_date,m.width_px,m.height_px,m.duration_seconds
from public.media_assets m join public.beaches b on b.id=m.beach_id join public.profiles p on p.id=m.photographer_id
where public.public_media_eligible(m.id);
grant select on public.media_public_gallery to anon,authenticated;

create or replace function public.resolve_public_gallery_storage(p_media_id uuid)
returns table(storage_bucket text,storage_path text,media_type public.media_type,content_type text)
language sql stable security definer set search_path=pg_catalog,public,pg_temp as $$
 select m.storage_bucket,m.storage_path,m.media_type,m.content_type from public.media_assets m
 where m.id=p_media_id and public.public_media_eligible(m.id);
$$;
revoke all on function public.resolve_public_gallery_storage(uuid) from public,anon,authenticated;
grant execute on function public.resolve_public_gallery_storage(uuid) to service_role;
comment on table public.owner_media_publications is 'Explicit owner authorization, independent of moderation. No client writes; blocked takedowns cannot be republished.';
-- Same authority boundary for the older public-review marker. UPDATE evaluates
-- owner/alignment against the locked current parent tuple, never ID alone.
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
 update public.surf_drops d set capture_locked_at=coalesce(d.capture_locked_at,now())
 where d.id=new.surf_drop_id and d.photographer_id=new.photographer_id
 and d.beach_id=new.beach_id and d.capture_local_date=new.capture_local_date
 and d.status='ready' and new.capture_taken_at is not null
 and new.capture_taken_at>=d.capture_start_at and new.capture_taken_at<d.capture_end_at;
 if not found then raise exception 'linked drop owner/capture facts invalid for public review'; end if;
 return new;
end $$;
commit;
