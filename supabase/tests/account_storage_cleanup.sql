-- TES-3: deleting an account records every media id it has at that moment.
-- Rollback-owned synthetic fixture (@example.test users, no physical bytes).
-- Stored objects never block that, and a deletion the database refuses leaves
-- the account's media, objects and cleanup list exactly as they were.
-- Concurrent inserts are excluded by the profile row lock; see the migration.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
do $$
declare
 leaver uuid:=gen_random_uuid(); stays uuid:=gen_random_uuid(); empty_acct uuid:=gen_random_uuid();
 beach uuid; hidden uuid:=gen_random_uuid(); draft uuid:=gen_random_uuid(); foreign_media uuid:=gen_random_uuid();
  reporter uuid:=gen_random_uuid(); reporter_media uuid:=gen_random_uuid(); msg text;
 priv text; r public.account_storage_cleanups%rowtype;
begin
 select id into beach from public.beaches where is_public limit 1;
 if beach is null then raise exception 'fixture requires a seeded public beach'; end if;
 insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated',u||'@example.test','{}','{}',now(),now() from unnest(array[leaver,stays,empty_acct,reporter]) u;
 insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type) values
  (hidden,leaver,beach,'photo','media-private',leaver||'/'||hidden||'.jpg','private','removed','ready',current_date,1024,'image/jpeg'),
  (draft,leaver,beach,'photo','media-private',leaver||'/'||draft||'.jpg','private','pending','uploading',current_date,1024,'image/jpeg'),
  (foreign_media,stays,beach,'photo','media-private',stays||'/'||foreign_media||'.jpg','private','removed','ready',current_date,1024,'image/jpeg'),
  (reporter_media,reporter,beach,'photo','media-private',reporter||'/'||reporter_media||'.jpg','private','removed','ready',current_date,1024,'image/jpeg');
 -- Object records as Storage writes them, with both owner columns set.
 insert into storage.objects(bucket_id,name,owner,owner_id) values
  ('media-private',leaver||'/'||draft||'.jpg',leaver,leaver::text),
  ('media-private','hidden/'||hidden||'/'||hidden||'.jpg',leaver,leaver::text),
  ('media-private','hidden/'||reporter_media||'/'||reporter_media||'.jpg',reporter,reporter::text),
  ('media-private','hidden/'||foreign_media||'/'||foreign_media||'.jpg',stays,stays::text);

 -- The account goes before its files, so nothing in Storage may depend on it.
 select string_agg(conrelid::regclass||'.'||conname,', ') into msg from pg_constraint
  where contype='f' and confrelid in ('auth.users'::regclass,'public.profiles'::regclass)
   and connamespace='storage'::regnamespace;
 if msg is not null then raise exception 'Storage depends on accounts: %', msg; end if;

 -- Refused deletion: filing a report is kept, so the whole transaction is undone.
 insert into public.moderation_reports(reporter_id,target_table,target_id,reason) values(reporter,'media_assets',gen_random_uuid(),'other');
 begin
  delete from auth.users where id=reporter;
  raise exception 'reporter deletion unexpectedly allowed' using errcode='P0002';
 exception when raise_exception then
  if sqlerrm not like '%provenance fields are immutable%' then raise; end if;
  if not exists (select 1 from auth.users where id=reporter) or not exists (select 1 from public.profiles where id=reporter)
   or not exists (select 1 from public.media_assets where id=reporter_media) then raise exception 'refused deletion changed the account'; end if;
  if not exists (select 1 from storage.objects where name='hidden/'||reporter_media||'/'||reporter_media||'.jpg') then raise exception 'refused deletion touched a file'; end if;
  if exists (select 1 from public.account_storage_cleanups where user_id=reporter) then raise exception 'refused deletion must record nothing'; end if;
 end;

 -- No client access; the service role cannot invent records.
 foreach priv in array array['SELECT','INSERT','UPDATE','DELETE'] loop
  if has_table_privilege('anon','public.account_storage_cleanups',priv)
   or has_table_privilege('authenticated','public.account_storage_cleanups',priv) then
   raise exception 'unsafe account_storage_cleanups grant: %', priv;
  end if;
 end loop;
 if has_table_privilege('service_role','public.account_storage_cleanups','INSERT')
  or not has_table_privilege('service_role','public.account_storage_cleanups','SELECT')
  or not has_table_privilege('service_role','public.account_storage_cleanups','UPDATE')
  or not has_table_privilege('service_role','public.account_storage_cleanups','DELETE') then
  raise exception 'unexpected service_role grants';
 end if;
 if not (select relrowsecurity from pg_class where oid='public.account_storage_cleanups'::regclass) then
  raise exception 'RLS must be enabled';
 end if;
 if has_function_privilege('authenticated','public.record_account_storage_cleanup()','EXECUTE')
  or has_function_privilege('anon','public.record_account_storage_cleanup()','EXECUTE') then
  raise exception 'trigger function must not be callable';
 end if;

 delete from auth.users where id in (leaver, empty_acct);
 if exists (select 1 from public.media_assets where id in (hidden,draft)) then raise exception 'media must cascade'; end if;
 if (select count(*) from storage.objects where name in (leaver||'/'||draft||'.jpg','hidden/'||hidden||'/'||hidden||'.jpg',
   'hidden/'||foreign_media||'/'||foreign_media||'.jpg')) <> 3 then raise exception 'objects must survive until the Storage API removes them'; end if;
 select * into r from public.account_storage_cleanups where user_id = leaver;
 if not found then raise exception 'deletion must record a cleanup'; end if;
 if (select array_agg(x order by x) from unnest(r.media_ids) x)
  is distinct from (select array_agg(x order by x) from unnest(array[hidden,draft]) x) then
  raise exception 'wrong media ids: %', r.media_ids;
 end if;
 if r.check_after > now() then raise exception 'cleanup must be due at once'; end if;
 if (select media_ids from public.account_storage_cleanups where user_id = empty_acct) is distinct from '{}'::uuid[] then
  raise exception 'an account without media still needs its folders swept';
 end if;
 if exists (select 1 from public.account_storage_cleanups where user_id = stays) then raise exception 'other accounts untouched'; end if;
 raise notice 'TES-3 account storage cleanup checks passed';
end $$;
rollback;
