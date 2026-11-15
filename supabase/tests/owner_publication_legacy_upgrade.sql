-- NOT RUN. DESTRUCTIVE-DISPOSABLE-DATABASE-ONLY historical upgrade fixture.
-- Requires a fresh coordinator-owned database at exact base c10ce7969b83e9f237e14b3b9b41d50515f19f9c,
-- BEFORE the owner-publication migration. No endpoint/default connection provided.
-- This file commits synthetic setup AND applies the candidate migration. Assertions
-- roll back, but setup/schema do not: executor must dispose of the ENTIRE registered
-- disposable database afterward under separate explicit authority. NEVER shared DB.
\set ON_ERROR_STOP on
begin;
set local statement_timeout='30s';
select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true),set_config('request.jwt.claims','{}',true);
do $$begin
 if to_regprocedure('public.publish_owned_media(uuid)') is not null then raise exception 'historical fixture requires pre-candidate schema'; end if;
 if not public.is_trusted_reviewer() then raise exception 'historical fixture requires genuine migration/test owner'; end if;
end $$;
create temporary table owner_publication_legacy_context(actor uuid, other_actor uuid, own_drop uuid, foreign_drop uuid, unpublish uuid, downgrade uuid, foreign_entry uuid, valid_entry uuid) on commit preserve rows;
insert into owner_publication_legacy_context select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid();
do $$
declare c record; b record; t timestamptz; mid uuid; n integer:=0;
begin
 select * into c from owner_publication_legacy_context;
 select id,timezone into b from public.beaches where is_public order by id limit 1;
 if b.id is null then raise exception 'seeded public beach required'; end if;
 t:='2026-11-11 09:00'::timestamp at time zone b.timezone;
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values(c.actor,'authenticated','authenticated',c.actor||'@example.test','{}','{}',now(),now()),(c.other_actor,'authenticated','authenticated',c.other_actor||'@example.test','{}','{}',now(),now());
 insert into public.user_roles(user_id,role) values(c.actor,'photographer'),(c.other_actor,'photographer') on conflict do nothing;
 insert into public.surf_drops(id,photographer_id,beach_id,title,capture_start_at,capture_end_at,capture_local_date,status)
 values(c.own_drop,c.actor,b.id,'historical own',t,t+interval '2 hours','2026-11-11','ready'),(c.foreign_drop,c.other_actor,b.id,'historical foreign',t,t+interval '2 hours','2026-11-11','ready');
 foreach mid in array array[c.unpublish,c.downgrade,c.foreign_entry,c.valid_entry] loop
  n:=n+1;
  insert into storage.objects(bucket_id,name,owner,owner_id,metadata) values(case when n<=2 then 'media-public' else 'media-private' end,c.actor||'/'||mid||'.jpg',c.actor,c.actor::text,'{"size":1024,"mimetype":"image/jpeg"}');
  -- Genuine historical marker accepts linked approved/public NULL capture rows.
  -- No disabled/replaced trigger, replica role, retirement flag or guard bypass.
  insert into public.media_assets(id,photographer_id,beach_id,surf_drop_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_taken_at,capture_local_date,declared_byte_size,content_type)
  values(mid,c.actor,b.id,case when n=3 then c.foreign_drop else c.own_drop end,'photo',case when n<=2 then 'media-public' else 'media-private' end,c.actor||'/'||mid||'.jpg',
   (case when n<=2 then 'public' else 'private' end)::public.media_visibility,(case when n<=2 then 'approved' else 'pending' end)::public.moderation_status,'ready',case when n=4 then t+interval '30 minutes' else null end,'2026-11-11',1024,'image/jpeg');
 end loop;
end $$;
commit;
-- Exact current additive migration, not a copied or weakened function body.
\ir ../migrations/20261111140000_owner_publication.sql
begin;
set local lock_timeout='3s';set local statement_timeout='30s';
select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true),set_config('request.jwt.claims','{}',true);
do $$
declare c record; before_row jsonb; foreign_before jsonb; denied boolean; path text;
begin
 select * into c from owner_publication_legacy_context;
 if not public.public_media_eligible(c.unpublish) or not public.public_media_eligible(c.downgrade) then raise exception 'legacy nonempty controls missing'; end if;
 select to_jsonb(d) into foreign_before from public.surf_drops d where id=c.foreign_drop;
 select storage_path into path from public.media_assets where id=c.unpublish;
 -- A simultaneous visibility downscope + parent rebind is not the exception.
 denied:=false;
 begin update public.media_assets set visibility='private',surf_drop_id=c.foreign_drop where id=c.unpublish;
 exception when sqlstate 'P0001' then if sqlerrm<>'linked drop owner/capture facts invalid for public review' then raise; end if;denied:=true;end;
 if not denied then raise exception 'foreign downscope/rebind accepted'; end if;
 update public.media_assets set visibility='private' where id=c.unpublish;
 if public.public_media_eligible(c.unpublish) then raise exception 'legacy unpublish failed'; end if;
 if exists(select 1 from storage.objects where bucket_id='media-public' and name=path) then raise exception 'existing metadata takedown trigger did not run'; end if;
 if not exists(select 1 from storage.objects where bucket_id='media-public' and name like path||'.revoked-%') then raise exception 'metadata rename control missing'; end if;
 update public.media_assets set moderation_status='pending' where id=c.downgrade;
 if public.public_media_eligible(c.downgrade) then raise exception 'legacy approved-to-pending failed'; end if;
 if not exists(select 1 from public.surf_drops where id=c.own_drop and capture_locked_at is not null) then raise exception 'downscope cleared sticky capture lock'; end if;
 -- Entry remains strict; the fixture's own failure is outside the exception arm.
 denied:=false;select to_jsonb(m) into before_row from public.media_assets m where id=c.foreign_entry;
 begin update public.media_assets set visibility='public' where id=c.foreign_entry;
 exception when sqlstate 'P0001' then if sqlerrm<>'linked drop owner/capture facts invalid for public review' then raise; end if;denied:=true;end;
 if not denied then raise exception 'foreign review entry accepted'; end if;
 if (select to_jsonb(m) from public.media_assets m where id=c.foreign_entry) is distinct from before_row then raise exception 'denied entry did not roll back'; end if;
 update public.media_assets set visibility='public' where id=c.valid_entry;

 if (select to_jsonb(d) from public.surf_drops d where id=c.foreign_drop) is distinct from foreign_before then raise exception 'foreign parent changed'; end if;
 raise notice 'legacy unpublish/downgrade, entry/rebind and trigger composition assertions passed';
end $$;
rollback;
-- Metadata rename is NOT physical byte deletion/revocation evidence.
-- Dispose registered disposable database; do not try Storage DELETE or real-user cleanup.
