-- Coordinator-run only. Standalone rollback-owned fixture; NOT RUN by author.
-- Storage rows here are synthetic metadata, NOT physical object/API validation.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
do $$
declare
 owner_id uuid:=gen_random_uuid(); other_id uuid:=gen_random_uuid(); beach uuid;
 ids uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
 i int; denied boolean; result uuid;
begin
 select id into beach from public.beaches where is_public limit 1;
 if beach is null then raise exception 'fixture requires a seeded public beach'; end if;
 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claims','{}',true);perform set_config('request.jwt.claim.role','',true);
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values(owner_id,'authenticated','authenticated',owner_id||'@example.test','{}','{}',now(),now()),(other_id,'authenticated','authenticated',other_id||'@example.test','{}','{}',now(),now());
 insert into public.user_roles(user_id,role) values(owner_id,'photographer'),(other_id,'photographer') on conflict do nothing;
 for i in 1..7 loop
  insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
  values(ids[i],owner_id,beach,'photo',case when i=7 then 'media-public' else 'media-private' end,owner_id||'/'||ids[i]||'.jpg',
   case when i in (2,7) then 'public'::public.media_visibility else 'private'::public.media_visibility end,
   case when i=5 then 'rejected'::public.moderation_status when i=7 then 'approved'::public.moderation_status else 'pending'::public.moderation_status end,
   case when i in (1,3) then 'uploading'::public.media_asset_status when i=6 then 'removed'::public.media_asset_status else 'ready'::public.media_asset_status end,
   current_date,1024,'image/jpeg');
  if i<>4 then
   insert into storage.objects(bucket_id,name,owner,owner_id,metadata)
   values(case when i=7 then 'media-public' else 'media-private' end,owner_id||'/'||ids[i]||'.jpg',owner_id,owner_id::text,'{"size":1024,"mimetype":"image/jpeg"}');
  end if;
 end loop;
 if public.public_media_eligible(ids[2]) then raise exception 'historical pending-public leaked'; end if;
 if not public.public_media_eligible(ids[7]) then raise exception 'legacy approved public changed'; end if;
 if has_table_privilege('authenticated','public.owner_media_publications','INSERT') or has_function_privilege('anon','public.resolve_public_gallery_storage(uuid)','EXECUTE') then raise exception 'unsafe grants'; end if;
 perform set_config('request.jwt.claim.sub',owner_id::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',owner_id,'role','authenticated')::text,true);
 execute 'set local role authenticated';
 perform public.finalize_media_upload(ids[1]);
 result:=public.publish_owned_media(ids[1]);
 if result<>ids[1] or not public.public_media_eligible(ids[1]) then raise exception 'owner positive publication failed'; end if;
 if public.publish_owned_media(ids[1])<>ids[1] then raise exception 'retry not idempotent'; end if;
 for i in 3..6 loop
  denied:=false;
  begin perform public.publish_owned_media(ids[i]); exception when sqlstate 'P0001' then denied:=SQLERRM in ('media is not publishable','finalized live object size/MIME required'); end;
  if not denied then raise exception 'uploading/missing/rejected/removed case % accepted',i; end if;
 end loop;
 denied:=false;
 begin insert into public.owner_media_publications(media_id,object_id,published_at) values(ids[2],gen_random_uuid(),now()); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'direct table bypass accepted'; end if;
 perform set_config('request.jwt.claim.sub',other_id::text,true);perform set_config('request.jwt.claims',json_build_object('sub',other_id,'role','authenticated')::text,true);
 denied:=false;begin perform public.publish_owned_media(ids[2]); exception when sqlstate 'P0001' then if sqlerrm<>'media not found for your account' then raise; end if;denied:=true; end;
 if not denied then raise exception 'foreign owner published'; end if;
 execute 'set local role anon';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claims','{}',true);
 denied:=false;begin perform public.publish_owned_media(ids[2]); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'anonymous publication accepted'; end if;
 if not exists(select 1 from public.media_public_gallery where id=ids[1]) or exists(select 1 from public.media_public_gallery where id=ids[2]) then raise exception 'anonymous gallery disagreement'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 if not exists(select 1 from public.resolve_public_gallery_storage(ids[1])) then raise exception 'gallery/resolver disagreement'; end if;
 update public.media_assets set moderation_status='removed' where id=ids[1];
 if public.public_media_eligible(ids[1]) or exists(select 1 from public.resolve_public_gallery_storage(ids[1])) then raise exception 'takedown content leak'; end if;
 update public.media_assets set moderation_status='pending' where id=ids[1];
 perform set_config('request.jwt.claim.sub',owner_id::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',owner_id,'role','authenticated')::text,true);execute 'set local role authenticated';
 denied:=false;begin perform public.publish_owned_media(ids[1]); exception when sqlstate 'P0001' then if sqlerrm<>'publication blocked; upload a new media asset' then raise; end if;denied:=true; end;
 if not denied then raise exception 'republish after takedown accepted'; end if;
 perform public.publish_owned_media(ids[2]);perform public.withdraw_owned_media_publication(ids[2]);
 if public.public_media_eligible(ids[2]) then raise exception 'withdrawal failed'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 raise notice 'owner-publication SQL positive/negative fixture passed; transaction will rollback';
end $$;
rollback;
