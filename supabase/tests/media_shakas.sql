-- HERO-81: give or withdraw a shaka on published public media.
-- Rollback-owned synthetic fixture (@example.test users, synthetic Storage
-- metadata rows; no physical bytes). Concurrent requests through the real API
-- are covered by apps/web/scripts/media-shakas.integration.mts.
-- Every role switch also sets the matching JWT claims, and reset role clears
-- them, so trusted (postgres) steps are never mistaken for a client.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
do $$
declare
 uowner uuid:=gen_random_uuid(); ua uuid:=gen_random_uuid(); ub uuid:=gen_random_uuid(); uanon uuid:=gen_random_uuid();
 beach uuid;
 legacy uuid:=gen_random_uuid();  -- legacy approved public photo
 owned uuid:=gen_random_uuid();   -- owner-published private-bucket photo
 priv uuid:=gen_random_uuid();    -- private, never published
 r record; denied boolean; n bigint; ledger_before bigint; standings_before bigint;
 fn text;
begin
 select id into beach from public.beaches where is_public limit 1;
 if beach is null then raise exception 'fixture requires a seeded public beach'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
  (uowner,'authenticated','authenticated',uowner||'@example.test','{}','{}',now(),now()),
  (ua,'authenticated','authenticated',ua||'@example.test','{}','{}',now(),now()),
  (ub,'authenticated','authenticated',ub||'@example.test','{}','{}',now(),now()),
  (uanon,'authenticated','authenticated',null,'{}','{}',now(),now());
 if (select count(*) from public.profiles where id in (uowner,ua,ub)) <> 3 then raise exception 'fixture expects profiles from handle_new_user'; end if;

 insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type) values
  (legacy,uowner,beach,'photo','media-public',uowner||'/'||legacy||'.jpg','public','approved','ready',current_date,512,'image/jpeg'),
  (owned,uowner,beach,'photo','media-private',uowner||'/'||owned||'.jpg','private','pending','ready',current_date,1024,'image/jpeg'),
  (priv,uowner,beach,'photo','media-private',uowner||'/'||priv||'.jpg','private','pending','ready',current_date,1024,'image/jpeg');
 insert into storage.objects(bucket_id,name,owner,owner_id,metadata) values
  ('media-public',uowner||'/'||legacy||'.jpg',uowner,uowner::text,'{"size":512,"mimetype":"image/jpeg"}'),
  ('media-private',uowner||'/'||owned||'.jpg',uowner,uowner::text,'{"size":1024,"mimetype":"image/jpeg"}'),
  ('media-private',uowner||'/'||priv||'.jpg',uowner,uowner::text,'{"size":1024,"mimetype":"image/jpeg"}');
 select count(*) into ledger_before from public.beachhero_connection_ledger;
 select count(*) into standings_before from public.surfhero_monthly_standings;

 -- Grants: no direct table access for any client role; internal helpers are private.
 foreach fn in array array['SELECT','INSERT','UPDATE','DELETE'] loop
  if has_table_privilege('anon','public.media_shakas',fn) or has_table_privilege('authenticated','public.media_shakas',fn)
   or has_table_privilege('service_role','public.media_shakas',fn) then
   raise exception 'unsafe media_shakas table grant: %', fn;
  end if;
 end loop;
 if has_function_privilege('anon','public.give_media_shaka(uuid)','EXECUTE')
  or has_function_privilege('anon','public.withdraw_media_shaka(uuid)','EXECUTE')
  or has_function_privilege('service_role','public.give_media_shaka(uuid)','EXECUTE')
  or has_function_privilege('service_role','public.withdraw_media_shaka(uuid)','EXECUTE')
  or has_function_privilege('anon','public.media_shaka_summary_for(uuid,uuid)','EXECUTE')
  or has_function_privilege('authenticated','public.media_shaka_summary_for(uuid,uuid)','EXECUTE')
  or has_function_privilege('authenticated','public.media_shaka_actor()','EXECUTE') then
  raise exception 'unsafe HERO-81 function grants';
 end if;
 if not has_function_privilege('authenticated','public.give_media_shaka(uuid)','EXECUTE')
  or not has_function_privilege('authenticated','public.withdraw_media_shaka(uuid)','EXECUTE')
  or not has_function_privilege('authenticated','public.media_shaka_summary(uuid)','EXECUTE')
  or not has_function_privilege('anon','public.media_shaka_summary(uuid)','EXECUTE')
  or not has_function_privilege('anon','public.public_media_eligible(uuid)','EXECUTE') then
  raise exception 'HERO-81 missing a required grant';
 end if;
 -- Reactions stay separate from identity claims, points and rankings.
 if exists(select 1 from pg_proc p join pg_namespace ns on ns.oid=p.pronamespace
   where ns.nspname='public' and p.proname in ('give_media_shaka','withdraw_media_shaka','media_shaka_summary','media_shaka_summary_for','media_shaka_actor')
   and pg_get_functiondef(p.oid) ~* '(ledger|ranking|standings|identity_claim|points)') then
  raise exception 'shaka functions must not touch identity, points or rankings';
 end if;

 -- Owner publishes one private-bucket item through the real RPC.
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated';
 perform public.publish_owned_media(owned);
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 if not public.public_media_eligible(legacy) or not public.public_media_eligible(owned) or public.public_media_eligible(priv) then
  raise exception 'fixture eligibility is not as expected';
 end if;

 -- Anonymous visitor: sees the count, cannot give or withdraw, learns nothing about private media.
 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','anon',true);perform set_config('request.jwt.claims','{"role":"anon"}',true);execute 'set local role anon';
 select * into r from public.media_shaka_summary(legacy);
 if not found or r.shaka_count<>0 or r.viewer_has_shaka or r.viewer_is_owner then raise exception 'anon summary wrong: %', r; end if;
 select count(*) into n from public.media_shaka_summary(priv);
 if n<>0 then raise exception 'private media summary leaked to anon'; end if;
 denied:=false;begin perform public.give_media_shaka(legacy); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'anon must not give a shaka'; end if;
 denied:=false;begin perform public.withdraw_media_shaka(legacy); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'anon must not withdraw a shaka'; end if;
 denied:=false;begin perform 1 from public.media_shakas; exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'anon must not read media_shakas'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Supabase anonymous sign-in session is not a signed-in account.
 perform set_config('request.jwt.claim.sub',uanon::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uanon,'role','authenticated','is_anonymous',true)::text,true);execute 'set local role authenticated';
 denied:=false;begin perform public.give_media_shaka(legacy); exception when sqlstate 'P0001' then if sqlerrm<>'authentication required' then raise; end if; denied:=true; end;
 if not denied then raise exception 'anonymous session must not give a shaka'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- One shaka per account per item; repeated give keeps the same result.
 perform set_config('request.jwt.claim.sub',ua::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);execute 'set local role authenticated';
 select * into r from public.give_media_shaka(legacy);
 if r.shaka_count<>1 or not r.viewer_has_shaka or r.viewer_is_owner then raise exception 'first give wrong: %', r; end if;
 select * into r from public.give_media_shaka(legacy);
 if r.shaka_count<>1 or not r.viewer_has_shaka then raise exception 'repeated give not idempotent: %', r; end if;
 denied:=false;begin perform 1 from public.media_shakas; exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'authenticated must not read media_shakas'; end if;
 denied:=false;begin insert into public.media_shakas(media_id,user_id) values(legacy,ub); exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'authenticated must not insert media_shakas directly'; end if;
 denied:=false;begin delete from public.media_shakas where media_id=legacy; exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'authenticated must not delete media_shakas directly'; end if;
 denied:=false;begin perform public.give_media_shaka(priv); exception when sqlstate 'P0001' then if sqlerrm<>'media is not available for shakas' then raise; end if; denied:=true; end;
 if not denied then raise exception 'shaka given to unpublished media'; end if;
 denied:=false;begin perform public.give_media_shaka(gen_random_uuid()); exception when sqlstate 'P0001' then if sqlerrm<>'media is not available for shakas' then raise; end if; denied:=true; end;
 if not denied then raise exception 'shaka given to missing media'; end if;
 select count(*) into n from public.media_shaka_summary(priv);
 if n<>0 then raise exception 'private media summary leaked to authenticated'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 perform set_config('request.jwt.claim.sub',ub::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ub,'role','authenticated')::text,true);execute 'set local role authenticated';
 select * into r from public.give_media_shaka(legacy);
 if r.shaka_count<>2 or not r.viewer_has_shaka then raise exception 'second account give wrong: %', r; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Owner sees the count but cannot shaka their own media.
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated';
 denied:=false;begin perform public.give_media_shaka(legacy); exception when sqlstate 'P0001' then if sqlerrm<>'you cannot give a shaka to your own media' then raise; end if; denied:=true; end;
 if not denied then raise exception 'owner gave a shaka to own media'; end if;
 select * into r from public.media_shaka_summary(legacy);
 if r.shaka_count<>2 or r.viewer_has_shaka or not r.viewer_is_owner then raise exception 'owner summary wrong: %', r; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Withdraw is idempotent and only removes the caller's own shaka.
 perform set_config('request.jwt.claim.sub',ua::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);execute 'set local role authenticated';
 select * into r from public.withdraw_media_shaka(legacy);
 if r.shaka_count<>1 or r.viewer_has_shaka then raise exception 'withdraw wrong: %', r; end if;
 select * into r from public.withdraw_media_shaka(legacy);
 if r.shaka_count<>1 or r.viewer_has_shaka then raise exception 'repeated withdraw not idempotent: %', r; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 if not exists(select 1 from public.media_shakas where media_id=legacy and user_id=ub) then raise exception 'withdraw removed another account''s shaka'; end if;

 -- Withdrawal of publication hides shakas and refuses new ones; own withdrawal still works.
 perform set_config('request.jwt.claim.sub',ua::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);execute 'set local role authenticated'; perform public.give_media_shaka(owned); execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 perform set_config('request.jwt.claim.sub',ub::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ub,'role','authenticated')::text,true);execute 'set local role authenticated'; perform public.give_media_shaka(owned); execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated'; perform public.withdraw_owned_media_publication(owned); execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 if public.public_media_eligible(owned) then raise exception 'publication withdrawal did not apply'; end if;
 perform set_config('request.jwt.claim.sub',ua::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);execute 'set local role authenticated';
 select count(*) into n from public.media_shaka_summary(owned);
 if n<>0 then raise exception 'withdrawn media still shows a shaka summary'; end if;
 denied:=false;begin perform public.give_media_shaka(owned); exception when sqlstate 'P0001' then if sqlerrm<>'media is not available for shakas' then raise; end if; denied:=true; end;
 if not denied then raise exception 'shaka given after publication withdrawal'; end if;
 select count(*) into n from public.withdraw_media_shaka(owned);
 if n<>0 then raise exception 'withdraw on unpublished media leaked a summary'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 if exists(select 1 from public.media_shakas where media_id=owned and user_id=ua) then raise exception 'own shaka not withdrawn on unpublished media'; end if;
 if not exists(select 1 from public.media_shakas where media_id=owned and user_id=ub) then raise exception 'other shaka lost on publication withdrawal'; end if;
 -- Republication of the same object restores the kept count.
 perform set_config('request.jwt.claim.sub',uowner::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',uowner,'role','authenticated')::text,true);execute 'set local role authenticated'; perform public.publish_owned_media(owned); execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);
 perform set_config('request.jwt.claim.sub',ub::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ub,'role','authenticated')::text,true);execute 'set local role authenticated';
 select * into r from public.media_shaka_summary(owned);
 if not found or r.shaka_count<>1 or not r.viewer_has_shaka then raise exception 'republished summary wrong: %', r; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Moderator takedown hides shakas and refuses new ones.
 update public.media_assets set moderation_status='rejected' where id=legacy;
 perform set_config('request.jwt.claim.sub',ua::text,true);perform set_config('request.jwt.claim.role','authenticated',true);perform set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);execute 'set local role authenticated';
 select count(*) into n from public.media_shaka_summary(legacy);
 if n<>0 then raise exception 'taken-down media still shows a shaka summary'; end if;
 denied:=false;begin perform public.give_media_shaka(legacy); exception when sqlstate 'P0001' then if sqlerrm<>'media is not available for shakas' then raise; end if; denied:=true; end;
 if not denied then raise exception 'shaka given after takedown'; end if;
 execute 'reset role';perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claim.role','',true);perform set_config('request.jwt.claims','{}',true);

 -- Media delete and account delete cascade.
 delete from public.media_assets where id=owned;
 if exists(select 1 from public.media_shakas where media_id=owned) then raise exception 'media delete did not cascade shakas'; end if;
 delete from auth.users where id=ub;
 if exists(select 1 from public.media_shakas where user_id=ub) then raise exception 'account delete did not cascade shakas'; end if;

 if (select count(*) from public.beachhero_connection_ledger)<>ledger_before
  or (select count(*) from public.surfhero_monthly_standings)<>standings_before then
  raise exception 'shakas changed points or rankings';
 end if;
 raise notice 'HERO-81 media shakas: all assertions passed';
end $$;
rollback;
