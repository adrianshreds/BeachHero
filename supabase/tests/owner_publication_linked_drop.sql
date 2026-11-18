-- Coordinator-run only; synthetic metadata, not physical Storage proof. NOT RUN by author.
begin;
set local lock_timeout='3s';set local statement_timeout='30s';
create function pg_temp.expect_publication_denial(mid uuid, expected text) returns void language plpgsql as $$
begin
 begin perform public.publish_owned_media(mid);
 exception when sqlstate 'P0001' then
  if sqlerrm=expected then return; end if;
  raise;
 end;
 raise exception 'expected publication denial: %',expected;
end $$;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); own_drop uuid:=gen_random_uuid(); foreign_drop uuid:=gen_random_uuid();
 beach uuid; other_beach uuid; tz text; other_tz text; start_at timestamptz; mids uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 missing uuid:=gen_random_uuid(); i integer; foreign_before jsonb; denied boolean;
begin
 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claims','{}',true);perform set_config('request.jwt.claim.role','',true);
 select id,timezone into beach,tz from public.beaches where is_public order by id limit 1;
 select id,timezone into other_beach,other_tz from public.beaches where is_public and id<>beach order by id limit 1;
 if other_beach is null then raise exception 'fixture requires two seeded public beaches'; end if;
 start_at:='2026-11-11 09:00'::timestamp at time zone tz;
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values(a,'authenticated','authenticated',a||'@example.test','{}','{}',now(),now()),(b,'authenticated','authenticated',b||'@example.test','{}','{}',now(),now());
 insert into public.user_roles(user_id,role) values(a,'photographer'),(b,'photographer') on conflict do nothing;
 insert into public.surf_drops(id,photographer_id,beach_id,title,capture_start_at,capture_end_at,capture_local_date,status)
 values(own_drop,a,beach,'own fixture',start_at,start_at+interval '2 hours','2026-11-11','ready'),(foreign_drop,b,beach,'foreign fixture',start_at,start_at+interval '2 hours','2026-11-11','ready');
 select to_jsonb(d) into foreign_before from public.surf_drops d where id=foreign_drop;
 for i in 1..6 loop
  insert into storage.objects(bucket_id,name,owner,owner_id,metadata) values('media-private',a||'/'||mids[i]||'.jpg',a,a::text,'{"size":1024,"mimetype":"image/jpeg"}');
 end loop;
 perform set_config('request.jwt.claim.sub',a::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',a,'role','authenticated')::text,true);execute 'set local role authenticated';
 for i in 1..6 loop
  -- Actual ordinary reservation and finalizer, not privileged ready-row fabrication.
  insert into public.media_assets(id,photographer_id,beach_id,surf_drop_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_taken_at,capture_local_date,declared_byte_size,content_type)
  values(mids[i],a,case when i=5 then other_beach else beach end,case when i=2 then foreign_drop else own_drop end,'photo','media-private',a||'/'||mids[i]||'.jpg','private','pending','uploading',
   -- Known times stay on their own beach-local capture_local_date (HERO-45 write rule):
   -- i=3 is 2026-11-12 09:30 local (date mismatch vs the 2026-11-11 drop), i=5 is
   -- 2026-11-11 09:30 in the other beach's timezone (beach mismatch vs the drop).
   case when i=6 then null when i=4 then start_at+interval '3 hours'
    when i=3 then '2026-11-12 09:30'::timestamp at time zone tz
    when i=5 then '2026-11-11 09:30'::timestamp at time zone other_tz
    else start_at+interval '30 minutes' end,
   case when i=3 then '2026-11-12'::date else '2026-11-11'::date end,1024,'image/jpeg');
  perform public.finalize_media_upload(mids[i]);
 end loop;
 perform pg_temp.expect_publication_denial(mids[2],'linked drop not found for your account');
 for i in 3..5 loop perform pg_temp.expect_publication_denial(mids[i],'linked drop capture facts do not match media'); end loop;
 -- i=6 (unknown time, beach + beach-local date match the drop) is publishable since
 -- HERO-45 20261114010200_optional_capture_time; asserted positively below.
 -- The sibling old review path must not stamp a foreign parent either.
 denied:=false;
 begin update public.media_assets set visibility='public' where id=mids[2];
 exception when sqlstate 'P0001' then if sqlerrm<>'linked drop owner/capture facts invalid for public review' then raise; end if;denied:=true;end;
 if not denied then raise exception 'foreign legacy public-review mutation accepted'; end if;
 -- Missing parent is rejected by the ordinary reservation FK, not falsely passed as RPC validation.
 denied:=false;
 begin insert into public.media_assets(id,photographer_id,beach_id,surf_drop_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
 values(missing,a,beach,gen_random_uuid(),'photo','media-private',a||'/'||missing||'.jpg','private','pending','uploading','2026-11-11',1024,'image/jpeg');
 exception when foreign_key_violation then denied:=true;end;
 if not denied then raise exception 'missing parent reservation accepted'; end if;
 perform pg_temp.expect_publication_denial(missing,'media not found for your account');
 if public.publish_owned_media(mids[1])<>mids[1] then raise exception 'own parent positive failed'; end if;
 if not public.public_media_eligible(mids[1]) then raise exception 'own parent publication invisible'; end if;
 if public.publish_owned_media(mids[6])<>mids[6] then raise exception 'own parent unknown-time positive failed'; end if;
 if not public.public_media_eligible(mids[6]) then raise exception 'own parent unknown-time publication invisible'; end if;
 for i in 2..5 loop if public.public_media_eligible(mids[i]) then raise exception 'denied linked media % became public',i; end if; end loop;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 if (select to_jsonb(d) from public.surf_drops d where id=foreign_drop) is distinct from foreign_before then raise exception 'foreign drop changed'; end if;
 if not exists(select 1 from public.surf_drops where id=own_drop and capture_locked_at is not null) then raise exception 'own parent capture lock missing'; end if;
 raise notice 'linked-parent owner/foreign/alignment fixture passed; rolling back';
end $$;
rollback;
-- Concurrency gate NOT RUN: two parent-owner sessions, pause publication after the
-- parent NO KEY UPDATE lock; concurrent capture UPDATE must wait then hit sticky
-- capture guard. Reverse schedule edits first -> publication must validate new facts.
-- Incompatible pre-existing media FOR UPDATE must yield NOWAIT55P03, never a
-- parent->media / legacy-media->parent wait cycle. No artificial passing barriers.
