-- HERO-80: trusted server-measured video duration, bound to the exact stored
-- object version, on every path to ready / publication / public eligibility.
-- Rollback-owned synthetic fixture (@example.test users, synthetic Storage
-- rows). Storage rows here are metadata only; the physical object + Storage
-- API lifecycle is covered by apps/web/scripts/video-duration.integration.mts.
-- Every role switch also sets the matching JWT claims: the owner's claims only
-- while acting as that owner, service_role claims for the server, and none after
-- reset role, so trusted (postgres) steps are never mistaken for a client.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
do $$
declare
 uowner uuid:=gen_random_uuid(); beach uuid;
 v1 uuid:=gen_random_uuid();  -- uploading video, full lifecycle
 v2 uuid:=gen_random_uuid();  -- trusted direct ready write without binding
 v3 uuid:=gen_random_uuid();  -- legacy public video (pre-HERO-80 shape)
 v4 uuid:=gen_random_uuid();  -- 90 kHz timescale boundary
 v5 uuid:=gen_random_uuid();  -- delete + re-upload replacement
 p1 uuid:=gen_random_uuid();  -- photo, unchanged
 o1 uuid; o3 uuid; o4 uuid; o5 uuid;
 denied boolean; err text;
begin
 select id into beach from public.beaches where is_public limit 1;
 if beach is null then raise exception 'fixture requires a seeded public beach'; end if;
 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claims','{}',true);perform set_config('request.jwt.claim.role','',true);
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 values(uowner,'authenticated','authenticated',uowner||'@example.test','{}','{}',now(),now());
 insert into public.user_roles(user_id,role) values(uowner,'photographer') on conflict do nothing;

 insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
 values
  (v1,uowner,beach,'video','media-private',uowner||'/'||v1||'.mp4','private','pending','uploading',current_date,1024,'video/mp4'),
  (v2,uowner,beach,'video','media-private',uowner||'/'||v2||'.mp4','private','pending','uploading',current_date,1024,'video/mp4'),
  (v4,uowner,beach,'video','media-private',uowner||'/'||v4||'.mov','private','pending','uploading',current_date,2048,'video/quicktime'),
  (v5,uowner,beach,'video','media-private',uowner||'/'||v5||'.mp4','private','pending','uploading',current_date,1024,'video/mp4'),
  (p1,uowner,beach,'photo','media-private',uowner||'/'||p1||'.jpg','private','pending','uploading',current_date,512,'image/jpeg');
 insert into storage.objects(bucket_id,name,owner,owner_id,metadata,version) values
  ('media-private',uowner||'/'||v1||'.mp4',uowner,uowner::text,'{"size":1024,"mimetype":"video/mp4"}','ver-a'),
  ('media-private',uowner||'/'||v2||'.mp4',uowner,uowner::text,'{"size":1024,"mimetype":"video/mp4"}','ver-a'),
  ('media-private',uowner||'/'||v4||'.mov',uowner,uowner::text,'{"size":2048,"mimetype":"video/quicktime"}','ver-a'),
  ('media-private',uowner||'/'||v5||'.mp4',uowner,uowner::text,'{"size":1024,"mimetype":"video/mp4"}','ver-a'),
  ('media-private',uowner||'/'||p1||'.jpg',uowner,uowner::text,'{"size":512,"mimetype":"image/jpeg"}','ver-a');
 select id into o1 from storage.objects where bucket_id='media-private' and name=uowner||'/'||v1||'.mp4';
 select id into o4 from storage.objects where bucket_id='media-private' and name=uowner||'/'||v4||'.mov';
 select id into o5 from storage.objects where bucket_id='media-private' and name=uowner||'/'||v5||'.mp4';

 -- Grants: only service_role measures/reads identities; nobody reads the table directly.
 if has_function_privilege('anon','public.record_video_duration_verification(uuid,uuid,text,bigint,bigint)','EXECUTE')
  or has_function_privilege('authenticated','public.record_video_duration_verification(uuid,uuid,text,bigint,bigint)','EXECUTE')
  or has_function_privilege('anon','public.trusted_media_object_identity(uuid)','EXECUTE')
  or has_function_privilege('authenticated','public.trusted_media_object_identity(uuid)','EXECUTE')
  or has_function_privilege('authenticated','public.media_video_duration_trusted(uuid,public.media_type,text,text,text,boolean)','EXECUTE')
  or has_table_privilege('authenticated','public.media_video_duration_verifications','SELECT')
  or has_table_privilege('authenticated','public.media_video_duration_verifications','INSERT')
  or has_table_privilege('anon','public.media_video_duration_verifications','SELECT')
  or has_table_privilege('service_role','public.media_video_duration_verifications','INSERT') then
  raise exception 'unsafe HERO-80 grants';
 end if;
 if not has_function_privilege('service_role','public.record_video_duration_verification(uuid,uuid,text,bigint,bigint)','EXECUTE')
  or not has_function_privilege('service_role','public.trusted_media_object_identity(uuid)','EXECUTE')
  or not has_function_privilege('authenticated','public.finalize_media_upload(uuid)','EXECUTE')
  or not has_function_privilege('authenticated','public.publish_owned_media(uuid)','EXECUTE')
  or not has_function_privilege('anon','public.public_media_eligible(uuid)','EXECUTE') then
  raise exception 'HERO-80 removed a required grant';
 end if;

 -- Missing: owner finalize of an unmeasured video is refused.
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated';
 denied:=false;begin perform public.finalize_media_upload(v1); exception when sqlstate 'P0001' then if sqlerrm<>'trusted server-measured video duration is missing or stale' then raise; end if; denied:=true; end;
 if not denied then raise exception 'unmeasured video finalized'; end if;
 denied:=false;begin perform public.record_video_duration_verification(v1,o1,'ver-a',20000,1000); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'authenticated forged a measurement'; end if;
 denied:=false;begin perform public.trusted_media_object_identity(v1); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'authenticated read an object identity'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Server (service_role) recording: exact rational boundary and version binding.
 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','service_role',true);perform set_config('request.jwt.claims','{"role":"service_role"}',true);execute 'set local role service_role';
 if (public.trusted_media_object_identity(v1)->>'object_version') is distinct from 'ver-a'
  or (public.trusted_media_object_identity(v1)->>'object_id')::uuid is distinct from o1
  or (public.trusted_media_object_identity(v1)->>'object_size')::bigint is distinct from 1024
  or (public.trusted_media_object_identity(v1)->>'bucket_id') is distinct from 'media-private'
  or (public.trusted_media_object_identity(v1)->>'name') is distinct from uowner||'/'||v1||'.mp4' then
  raise exception 'identity lookup wrong';
 end if;
 denied:=false;begin perform public.record_video_duration_verification(v1,o1,'ver-a',20001,1000); exception when sqlstate 'P0001' then if sqlerrm<>'measured video duration exceeds 20 seconds' then raise; end if; denied:=true; end;
 if not denied then raise exception 'one tick over 20 s (20001/1000) recorded'; end if;
 denied:=false;begin perform public.record_video_duration_verification(v4,o4,'ver-a',20*90000+1,90000); exception when sqlstate 'P0001' then if sqlerrm<>'measured video duration exceeds 20 seconds' then raise; end if; denied:=true; end;
 if not denied then raise exception 'one tick over 20 s (1800001/90000) recorded'; end if;
 perform public.record_video_duration_verification(v4,o4,'ver-a',20*90000,90000);
 denied:=false;begin perform public.record_video_duration_verification(v1,o1,'ver-other',20000,1000); exception when sqlstate 'P0001' then if sqlerrm<>'stored object changed since it was measured' then raise; end if; denied:=true; end;
 if not denied then raise exception 'measurement for another version recorded'; end if;
 denied:=false;begin perform public.record_video_duration_verification(v1,gen_random_uuid(),'ver-a',20000,1000); exception when sqlstate 'P0001' then if sqlerrm<>'stored object changed since it was measured' then raise; end if; denied:=true; end;
 if not denied then raise exception 'measurement for another object recorded'; end if;
 denied:=false;begin perform public.record_video_duration_verification(p1,gen_random_uuid(),'ver-a',1,1); exception when sqlstate 'P0001' then denied:=true; end;
 if not denied then raise exception 'photo measurement recorded'; end if;
 perform public.record_video_duration_verification(v1,o1,'ver-a',20000,1000);  -- exactly 20 s
 perform public.record_video_duration_verification(v5,o5,'ver-a',20000,1000);
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Stale: the object is overwritten (new version) after measurement.
 update storage.objects set version='ver-b' where id=o1;
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated';
 denied:=false;begin perform public.finalize_media_upload(v1); exception when sqlstate 'P0001' then if sqlerrm<>'trusted server-measured video duration is missing or stale' then raise; end if; denied:=true; end;
 if not denied then raise exception 'stale measurement finalized'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 -- Same version but a different size is also stale.
 update storage.objects set version='ver-a', metadata='{"size":1025,"mimetype":"video/mp4"}' where id=o1;
 if public.media_video_duration_trusted(v1,'video','video/mp4','media-private',uowner||'/'||v1||'.mp4',true) then raise exception 'size change not stale'; end if;
 update storage.objects set metadata='{"size":1024,"mimetype":"video/mp4"}' where id=o1;

 -- Replacement by delete + re-upload: new object id, old binding no longer matches.
 -- Newer Storage blocks direct SQL deletes unless this is set (no-op otherwise).
 perform set_config('storage.allow_delete_query','true',true);
 delete from storage.objects where id=o5;
 insert into storage.objects(bucket_id,name,owner,owner_id,metadata,version)
 values('media-private',uowner||'/'||v5||'.mp4',uowner,uowner::text,'{"size":1024,"mimetype":"video/mp4"}','ver-a');
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated';
 denied:=false;begin perform public.finalize_media_upload(v5); exception when sqlstate 'P0001' then if sqlerrm<>'trusted server-measured video duration is missing or stale' then raise; end if; denied:=true; end;
 if not denied then raise exception 'replaced object finalized on the old measurement'; end if;

 -- Exactly 20 s (both timescales) finalizes and publishes; photos unchanged.
 perform public.finalize_media_upload(v1);
 perform public.finalize_media_upload(v4);
 perform public.finalize_media_upload(p1);
 if public.publish_owned_media(v1)<>v1 or public.publish_owned_media(p1)<>p1 then raise exception 'positive publication failed'; end if;
 if not public.public_media_eligible(v1) or not public.public_media_eligible(p1) then raise exception 'published media not eligible'; end if;
 if not exists(select 1 from public.media_public_gallery where id=v1) then raise exception 'gallery disagrees with eligibility'; end if;
 if public.publish_owned_media(v1)<>v1 then raise exception 'publish retry not idempotent'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Replacement after publication ends eligibility and blocks re-publication.
 update storage.objects set version='ver-c' where id=o1;
 if public.public_media_eligible(v1) then raise exception 'replaced published video still eligible'; end if;
 if exists(select 1 from public.media_public_gallery where id=v1) then raise exception 'replaced video still in gallery'; end if;
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated';
 denied:=false;begin perform public.publish_owned_media(v1); exception when sqlstate 'P0001' then if sqlerrm<>'trusted server-measured video duration is missing or stale' then raise; end if; denied:=true; end;
 if not denied then raise exception 'replaced video re-published'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 if (select status from public.media_assets where id=v1)<>'ready' then raise exception 'replaced row was altered'; end if;
 if not exists(select 1 from public.owner_media_publications where media_id=v1) then raise exception 'publication receipt removed'; end if;

 -- Trusted direct writes (postgres / reviewers) cannot skip the binding.
 denied:=false;begin update public.media_assets set status='ready' where id=v2; exception when sqlstate 'P0001' then if sqlerrm<>'trusted server-measured video duration is missing or stale' then raise; end if; denied:=true; end;
 if not denied then raise exception 'direct ready write of unmeasured video accepted'; end if;
 denied:=false;begin
  insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
  values(gen_random_uuid(),uowner,beach,'video','media-public',uowner||'/direct.mp4','public','approved','ready',current_date,1024,'video/mp4');
 exception when sqlstate 'P0001' then if sqlerrm<>'trusted server-measured video duration is missing or stale' then raise; end if; denied:=true; end;
 if not denied then raise exception 'direct ready+public video insert accepted'; end if;

 -- Legacy public video (as it existed before HERO-80): grandfathered for its
 -- exact bytes, never counts for finalize/publish, replacement ends it.
 -- Built through a temporary measured binding (the guard only admits a measured
 -- binding), then reduced to exactly what the migration backfill writes.
 insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
 values(v3,uowner,beach,'video','media-public',uowner||'/'||v3||'.mp4','private','pending','uploading',current_date,1024,'video/mp4');
 insert into storage.objects(bucket_id,name,owner,owner_id,metadata,version)
 values('media-public',uowner||'/'||v3||'.mp4',uowner,uowner::text,'{"size":1024,"mimetype":"video/mp4"}','ver-a')
 returning id into o3;
 insert into public.media_video_duration_verifications(media_id,object_id,object_version,object_size,duration_units,duration_timescale,source)
 values(v3,o3,'ver-a',1024,1,1,'server_measured');
 update public.media_assets set status='ready',visibility='public',moderation_status='approved' where id=v3;
 delete from public.media_video_duration_verifications where media_id=v3;
 if public.public_media_eligible(v3) then raise exception 'unbound legacy video eligible'; end if;
 -- The row the migration's upgrade backfill writes for an already-public video.
 insert into public.media_video_duration_verifications(media_id,object_id,object_version,object_size,source)
 values(v3,o3,'ver-a',1024,'legacy_public');
 if not public.public_media_eligible(v3) then raise exception 'grandfathered legacy video lost eligibility'; end if;
 if public.media_video_duration_trusted(v3,'video','video/mp4','media-public',uowner||'/'||v3||'.mp4',true) then raise exception 'legacy binding counted as measured'; end if;
 update storage.objects set version='ver-b' where id=o3;
 if public.public_media_eligible(v3) then raise exception 'replaced legacy video still eligible'; end if;
 -- Shape: a legacy binding cannot carry a duration; a measured one cannot exceed 20 s.
 denied:=false;begin
  insert into public.media_video_duration_verifications(media_id,object_id,object_version,object_size,duration_units,duration_timescale,source)
  values(v2,gen_random_uuid(),'x',1024,20001,1000,'server_measured');
 exception when check_violation then denied:=true; end;
 if not denied then raise exception 'shape check allowed > 20 s'; end if;

 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 raise notice 'HERO-80 video duration verification SQL fixture passed; transaction will rollback';
end $$;
rollback;
