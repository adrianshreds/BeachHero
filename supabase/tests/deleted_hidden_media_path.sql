-- TES-3: the owner path of a deleted hidden upload stays closed to its owner,
-- the record goes with the account, and reporters stay protected from a
-- half-finished account deletion.
-- Rollback-owned synthetic fixture (@example.test users, no physical bytes).
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
create temp table tes3_ids(k text primary key, v uuid not null) on commit drop;
insert into tes3_ids select k, gen_random_uuid() from unnest(array['owner','stranger','gone','reporter','hidden','visible','kept','cascaded']) k;
grant select on tes3_ids to authenticated;
create function pg_temp.id(p text) returns uuid language sql as $$ select v from tes3_ids where k=p $$;
create function pg_temp.path(p_owner text, p_media text) returns text language sql as $$ select pg_temp.id(p_owner)||'/'||pg_temp.id(p_media)||'.jpg' $$;
-- Try a Storage write as a signed-in user. Only an RLS refusal counts as refused.
create function pg_temp.write_refused(p_user uuid, p_bucket text, p_name text, p_from text default null) returns boolean
language plpgsql as $$
declare n int; moved boolean;
begin
 perform set_config('request.jwt.claims', json_build_object('sub',p_user,'role','authenticated')::text, true);
 perform set_config('request.jwt.claim.sub', p_user::text, true);
 set local role authenticated;
 begin
  if p_from is null then
   insert into storage.objects(bucket_id,name,owner,owner_id) values(p_bucket,p_name,p_user,p_user::text);
  else
   update storage.objects set name=p_name where bucket_id=p_bucket and name=p_from;
   get diagnostics n = row_count;
   if n<>1 then raise exception 'move fixture: % rows', n; end if;
  end if;
  moved := true;
 exception when insufficient_privilege then
  moved := false;
 end;
 reset role;
 perform set_config('request.jwt.claims','',true);
 perform set_config('request.jwt.claim.sub','',true);
 return not moved;
end $$;
do $$
declare beach uuid; priv text; r text;
begin
 select id into beach from public.beaches where is_public limit 1;
 if beach is null then raise exception 'fixture requires a seeded public beach'; end if;
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  select v,'authenticated','authenticated',v||'@example.test','{}','{}',now(),now() from tes3_ids where k in ('owner','stranger','gone','reporter');
 insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
  select pg_temp.id(m),pg_temp.id(o),beach,'photo','media-private',pg_temp.path(o,m),'private',s::public.moderation_status,st::public.media_asset_status,current_date,1024,'image/jpeg'
  from (values ('owner','hidden','removed','ready'),('owner','visible','pending','uploading'),('owner','kept','removed','ready'),('gone','cascaded','removed','ready')) f(o,m,s,st);

 foreach r in array array['anon','authenticated','service_role'] loop
  foreach priv in array array['SELECT','INSERT','UPDATE','DELETE'] loop
   if has_table_privilege(r,'public.deleted_hidden_media_paths',priv) then raise exception 'unsafe grant: % %', r, priv; end if;
  end loop;
  if has_function_privilege(r,'public.record_deleted_hidden_media_path()','EXECUTE') then raise exception 'trigger function must not be callable by %', r; end if;
 end loop;
 if not (select relrowsecurity from pg_class where oid='public.deleted_hidden_media_paths'::regclass) then raise exception 'RLS must be enabled'; end if;
 if has_function_privilege('service_role','public.media_private_path_was_hidden(text)','EXECUTE') then raise exception 'unexpected helper grant'; end if;

 -- Closed while the hidden record exists (20261124110000), and after it is deleted.
 if not pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.path('owner','hidden')) then raise exception 'hidden path open before deletion'; end if;
 delete from public.media_assets where id in (pg_temp.id('hidden'),pg_temp.id('visible'));
 if (select array_agg(storage_path) from public.deleted_hidden_media_paths where owner_id=pg_temp.id('owner'))
  is distinct from array[pg_temp.path('owner','hidden')] then raise exception 'exactly the deleted hidden path must be recorded'; end if;
 if not pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.path('owner','hidden')) then raise exception 'deleted hidden path reopened'; end if;
 if not pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.path('owner','kept')) then raise exception 'still-hidden path open'; end if;

 -- Nothing else is narrowed: the other deleted path, a new path and another bucket still work.
 if pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.path('owner','visible')) then raise exception 'never-hidden path must stay open'; end if;
 if pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.id('owner')||'/new.jpg') then raise exception 'new path must stay open'; end if;
 if pg_temp.write_refused(pg_temp.id('owner'),'avatars',pg_temp.path('owner','hidden')) then raise exception 'other buckets untouched'; end if;
 if not pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.path('owner','hidden'),pg_temp.id('owner')||'/new.jpg') then raise exception 'move onto the deleted hidden path'; end if;
 if pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.id('owner')||'/new2.jpg',pg_temp.id('owner')||'/new.jpg') then raise exception 'an ordinary move must still work'; end if;
 -- The helper answers only about the caller's own paths.
 perform set_config('request.jwt.claims', json_build_object('sub',pg_temp.id('stranger'),'role','authenticated')::text, true);
 perform set_config('request.jwt.claim.sub', pg_temp.id('stranger')::text, true);
 if public.media_private_path_was_hidden(pg_temp.path('owner','hidden')) then raise exception 'helper leaks another account''s path'; end if;
 perform set_config('request.jwt.claims','',true); perform set_config('request.jwt.claim.sub','',true);

 -- Account deletion: works with hidden media, leaves no path record, and a
 -- token that outlives the account cannot store private media.
 if pg_temp.write_refused(pg_temp.id('gone'),'media-private',pg_temp.id('gone')||'/before.jpg') then raise exception 'fixture: upload works before deletion'; end if;
 delete from auth.users where id in (pg_temp.id('gone'),pg_temp.id('owner'));
 if exists (select 1 from public.deleted_hidden_media_paths where owner_id in (pg_temp.id('gone'),pg_temp.id('owner'))) then raise exception 'path records must go with the account'; end if;
 if not pg_temp.write_refused(pg_temp.id('gone'),'media-private',pg_temp.path('gone','cascaded'))
  or not pg_temp.write_refused(pg_temp.id('gone'),'media-private',pg_temp.id('gone')||'/after.jpg')
  or not pg_temp.write_refused(pg_temp.id('owner'),'media-private',pg_temp.path('owner','hidden')) then
  raise exception 'a leftover token stored private media';
 end if;

 -- Why the account preflight includes reporters: their deletion is refused here.
 -- If this starts succeeding, revisit RETAINED_REFERENCES in owner-deletion.ts.
 insert into public.moderation_reports(reporter_id,target_table,target_id,reason) values(pg_temp.id('reporter'),'media_assets',gen_random_uuid(),'other');
 begin
  delete from auth.users where id=pg_temp.id('reporter');
  raise exception 'reporter deletion unexpectedly allowed' using errcode='P0002';
 exception when raise_exception then
  if sqlerrm not like '%provenance fields are immutable%' then raise; end if;
 end;
 raise notice 'TES-3 deleted hidden path checks passed';
end $$;
rollback;
