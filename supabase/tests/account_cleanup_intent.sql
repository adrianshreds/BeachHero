-- TES-3: a media id is used once and keeps its owner, and an account deletion is
-- recorded before it is attempted or not attempted at all.
-- Rollback-owned synthetic fixture (@example.test users, no physical bytes).
-- The two-session races are in .github/workflows/supabase.yml.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
create function pg_temp.add_media(p_id uuid, p_owner uuid) returns text language plpgsql as $$
begin
 insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
 values (p_id,p_owner,(select id from public.beaches where is_public limit 1),'photo','media-private',p_owner||'/'||gen_random_uuid()||'.jpg','private','removed','ready',current_date,1024,'image/jpeg');
 return 'added';
exception when unique_violation then return 'refused';
end $$;
create function pg_temp.prepare(p_user uuid) returns text language plpgsql as $$
begin
 perform public.prepare_account_storage_cleanup(p_user);
 return 'prepared';
exception when others then return sqlstate;
end $$;
do $$
declare
 leaver uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); reporter uuid:=gen_random_uuid(); silent uuid:=gen_random_uuid(); nobody uuid:=gen_random_uuid();
 hidden uuid:=gen_random_uuid(); single uuid:=gen_random_uuid(); late uuid:=gen_random_uuid(); kept uuid:=gen_random_uuid();
 reporter_media uuid:=gen_random_uuid(); silent_media uuid:=gen_random_uuid(); undone uuid:=gen_random_uuid(); dropped uuid:=gen_random_uuid(); rolling uuid:=gen_random_uuid();
 r public.account_storage_cleanups%rowtype; priv text; who text; t record; n int;
begin
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated',u||'@example.test','{}','{}',now(),now() from unnest(array[leaver,other,reporter,silent]) u;
 perform pg_temp.add_media(hidden,leaver), pg_temp.add_media(single,leaver), pg_temp.add_media(kept,other),
  pg_temp.add_media(reporter_media,reporter), pg_temp.add_media(silent_media,silent);

 -- Grants.
 foreach who in array array['anon','authenticated','service_role'] loop
  foreach priv in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'] loop
   if has_table_privilege(who,'public.used_media_ids',priv) then raise exception 'unsafe used_media_ids grant: % %', who, priv; end if;
  end loop;
  for t in select f from unnest(array['public.prepare_account_storage_cleanup(uuid)','public.due_account_storage_cleanups(uuid,integer)']) f loop
   if has_function_privilege(who,t.f,'EXECUTE') <> (who='service_role') then raise exception 'wrong execute grant: % %', who, t.f; end if;
  end loop;
  if has_function_privilege(who,'public.register_media_id()','EXECUTE') or has_function_privilege(who,'public.keep_media_identity()','EXECUTE') then
   raise exception 'trigger functions must not be callable';
  end if;
 end loop;
 if not (select relrowsecurity from pg_class where oid='public.used_media_ids'::regclass) then raise exception 'RLS must be enabled'; end if;
 if has_table_privilege('service_role','public.account_storage_cleanups','INSERT') then raise exception 'records are written by the database only'; end if;

 -- An existing record keeps its id and its owner; other changes still work.
 begin
  update public.media_assets set photographer_id=other where id=hidden;
  raise exception 'owner change allowed' using errcode='P0002';
 exception when check_violation then null; end;
 begin
  update public.media_assets set id=gen_random_uuid() where id=hidden;
  raise exception 'id change allowed' using errcode='P0002';
 exception when check_violation then null; end;
 update public.media_assets set updated_at=now(), photographer_id=leaver, id=hidden where id=hidden;

 -- One upload deleted: its id stays used, for anyone.
 delete from public.media_assets where id=single;
 if pg_temp.add_media(single,other) <> 'refused' or pg_temp.add_media(single,leaver) <> 'refused' then raise exception 'a deleted upload''s id was used again'; end if;
 -- An id whose insert failed was never used.
 begin
  if pg_temp.add_media(undone,other) <> 'added' then raise exception 'first use refused'; end if;
  raise exception 'undo' using errcode='P0099';
 exception when sqlstate 'P0099' then null; end;
 if pg_temp.add_media(undone,other) <> 'added' then raise exception 'an undone insert must not use up its id'; end if;
 -- An upsert that only updates is not a second use.
 insert into public.media_assets select * from public.media_assets where id=hidden on conflict (id) do update set updated_at=now();

 -- Nothing is prepared for an account Auth does not have, or while the
 -- deletion could not be recorded or an id could be used again.
 if pg_temp.prepare(nobody) <> 'P0002' then raise exception 'unknown account prepared'; end if;
 for t in select * from (values
   ('public.profiles','profiles_record_account_storage_cleanup'),
   ('public.media_assets','media_assets_register_id'),
   ('public.media_assets','media_assets_keep_identity')) v(tab,trg) loop
  foreach who in array array['disable','enable replica'] loop
   execute format('alter table %s %s trigger %I', t.tab, who, t.trg);
   if pg_temp.prepare(leaver) <> '55000' then raise exception 'prepared although % is off (%)', t.trg, who; end if;
   execute format('alter table %s enable trigger %I', t.tab, t.trg);
  end loop;
 end loop;
 if exists (select 1 from public.account_storage_cleanups where user_id in (leaver,nobody)) then raise exception 'a refused preparation must record nothing'; end if;

 -- The intent holds every id, is not due while the account exists, and can be repeated.
 set local role service_role;
 perform public.prepare_account_storage_cleanup(leaver);
 reset role;
 select * into r from public.account_storage_cleanups where user_id=leaver;
 if r.deleted_at is not null or r.media_ids <> array[hidden] then raise exception 'wrong intent: %', r; end if;
 if exists (select 1 from public.due_account_storage_cleanups() d where d=leaver) then raise exception 'an existing account must not be due'; end if;
 perform pg_temp.add_media(late,leaver), pg_temp.add_media(dropped,leaver);
 perform public.prepare_account_storage_cleanup(leaver);
 delete from public.media_assets where id=dropped;
 perform public.prepare_account_storage_cleanup(leaver), public.prepare_account_storage_cleanup(reporter);

 -- A deletion the database refuses keeps the account and its intent.
 insert into public.moderation_reports(reporter_id,target_table,target_id,reason) values(reporter,'media_assets',gen_random_uuid(),'other');
 begin
  delete from auth.users where id=reporter;
  raise exception 'reporter deletion unexpectedly allowed' using errcode='P0002';
 exception when raise_exception then
  if sqlerrm not like '%provenance fields are immutable%' then raise; end if;
 end;
 if not exists (select 1 from public.media_assets where id=reporter_media)
  or not exists (select 1 from public.account_storage_cleanups where user_id=reporter and deleted_at is null)
  or exists (select 1 from public.due_account_storage_cleanups() d where d=reporter) then raise exception 'refused deletion changed something'; end if;

 -- The deletion turns the intent into an open record with everything it had.
 delete from auth.users where id=leaver;
 select * into r from public.account_storage_cleanups where user_id=leaver;
 if r.deleted_at is null or (select array_agg(x order by x) from unnest(r.media_ids) x)
  is distinct from (select array_agg(x order by x) from unnest(array[hidden,late,dropped]) x) then raise exception 'wrong record: %', r; end if;
 if not exists (select 1 from public.due_account_storage_cleanups() d where d=leaver) then raise exception 'deleted account must be due'; end if;
 -- Reuse is refused while the cleanup is open, and after it was closed.
 foreach rolling in array array[hidden,late,dropped] loop
  if pg_temp.add_media(rolling,other) <> 'refused' then raise exception 'reused during an open cleanup'; end if;
 end loop;
 begin
  update public.media_assets set id=hidden where id=kept;
  raise exception 'reused by changing an id' using errcode='P0002';
 exception when check_violation then null; end;
 delete from public.account_storage_cleanups where user_id=leaver;
 if pg_temp.add_media(hidden,other) <> 'refused' then raise exception 'reused after the cleanup closed'; end if;

 -- Even if the trigger is lost after the preparation, the intent survives and is due.
 perform public.prepare_account_storage_cleanup(silent);
 alter table public.profiles disable trigger profiles_record_account_storage_cleanup;
 delete from auth.users where id=silent;
 alter table public.profiles enable trigger profiles_record_account_storage_cleanup;
 if exists (select 1 from public.media_assets where id=silent_media) then raise exception 'media must cascade'; end if;
 if not exists (select 1 from public.account_storage_cleanups where user_id=silent and deleted_at is null and media_ids=array[silent_media])
  or not exists (select 1 from public.due_account_storage_cleanups() d where d=silent) then raise exception 'the intent must survive on its own'; end if;

 -- Paging and the due time.
 insert into public.account_storage_cleanups(user_id) select gen_random_uuid() from generate_series(1,5);
 select count(*) into n from public.due_account_storage_cleanups(null,2);
 if n <> 2 then raise exception 'page size ignored: %', n; end if;
 if exists (select 1 from public.due_account_storage_cleanups(silent) d where d<=silent) then raise exception 'paging must move forward'; end if;
 update public.account_storage_cleanups set check_after=now()+interval '1 hour' where user_id=silent;
 if exists (select 1 from public.due_account_storage_cleanups() d where d=silent) then raise exception 'not due yet'; end if;

 -- Everything that exists is registered.
 if exists (select 1 from public.media_assets m where not exists (select 1 from public.used_media_ids u where u.media_id=m.id)) then raise exception 'an existing id is not registered'; end if;
 raise notice 'TES-3 account cleanup intent checks passed';
end $$;
rollback;
