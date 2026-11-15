-- Atlas-owned execution only, after all migrations. NOT RUN by builder.
-- Run with psql -X --no-password -v ON_ERROR_STOP=1 -f <this-file> on an admitted
-- disposable target as postgres. Synthetic Storage metadata is not object/API proof.
-- All writes belong to this transaction; collision refuses, never cleans existing rows.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $$
<<report_fixture>>
declare
  owner_id uuid := 'b7190000-0000-4000-8000-000000000001';
  viewer_id uuid := 'b7190000-0000-4000-8000-000000000002';
  moderator_id uuid := 'b7190000-0000-4000-8000-000000000003';
  beach_id uuid := 'b7190000-0000-4000-8000-000000000004';
  search_id uuid := 'b7190000-0000-4000-8000-000000000005';
  candidate_id uuid := 'b7190000-0000-4000-8000-000000000006';
  -- pending published, legacy approved, authorized private, unrelated private,
  -- withdrawn publication, removed asset, moderation-removed asset, missing target.
  ids uuid[] := array[
    'b7190000-0000-4000-8000-000000000011'::uuid,
    'b7190000-0000-4000-8000-000000000012'::uuid,
    'b7190000-0000-4000-8000-000000000013'::uuid,
    'b7190000-0000-4000-8000-000000000014'::uuid,
    'b7190000-0000-4000-8000-000000000015'::uuid,
    'b7190000-0000-4000-8000-000000000016'::uuid,
    'b7190000-0000-4000-8000-000000000017'::uuid,
    'b7190000-0000-4000-8000-000000000018'::uuid];
  object_id uuid;
  i integer;
  denied boolean;
  report public.moderation_reports%rowtype;
  first_report uuid;
  media_before jsonb;
  publications_before jsonb;
  target uuid;
  acl_before jsonb;
  acl_after jsonb;
  anon_can_execute boolean;
begin
  -- Snapshot must precede CREATE OR REPLACE in the parent's outer transaction.
  acl_before:=nullif(current_setting('beachhero.report_acl_before', true),'')::jsonb;
  if acl_before is null then raise exception 'pre-migration report ACL snapshot required'; end if;
  select jsonb_build_object('oid',p.oid,'owner',p.proowner,'acl',to_jsonb(p.proacl),
    'anon_execute',has_function_privilege('anon',p.oid,'EXECUTE'),
    'authenticated_execute',has_function_privilege('authenticated',p.oid,'EXECUTE'))
  into acl_after from pg_catalog.pg_proc p
  where p.oid='public.submit_media_report(uuid,text,text)'::regprocedure;
  if acl_before is distinct from acl_after then raise exception 'report migration changed existing ACL'; end if;
  anon_can_execute:=(acl_after->>'anon_execute')::boolean;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  -- Refuse occupied fixture namespace, including missing-target sentinel and paths.
  if exists(select 1 from auth.users where id in (owner_id,viewer_id,moderator_id)
      or email like 'report-eligibility-%@example.test')
    or exists(select 1 from public.profiles where id in (owner_id,viewer_id,moderator_id))
    or exists(select 1 from public.beaches where id=beach_id or slug='report-eligibility-fixture')
    or exists(select 1 from public.media_assets where id=any(ids) or photographer_id=owner_id)
    or exists(select 1 from public.footage_search_requests where id=search_id)
    or exists(select 1 from public.footage_candidates where id=candidate_id)
    or exists(select 1 from public.owner_media_publications where media_id=any(ids))
    or exists(select 1 from public.moderation_reports where target_id=any(ids))
    or exists(select 1 from storage.objects where name like report_fixture.owner_id::text||'/%')
  then raise exception 'report fixture collision: refusing existing data'; end if;

  insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  values
    (owner_id,'authenticated','authenticated','report-eligibility-owner@example.test','{}','{}',now(),now()),
    (viewer_id,'authenticated','authenticated','report-eligibility-viewer@example.test','{}','{}',now(),now()),
    (moderator_id,'authenticated','authenticated','report-eligibility-moderator@example.test','{}','{}',now(),now());
  insert into public.user_roles(user_id,role) values(owner_id,'photographer'),(moderator_id,'moderator');
  update public.profiles set matching_opt_in=true where id=viewer_id;
  insert into public.beaches(id,slug,name,region,timezone,is_public)
  values(beach_id,'report-eligibility-fixture','Synthetic report fixture','Synthetic','UTC',true);
  for i in 1..7 loop
    insert into public.media_assets(id,photographer_id,beach_id,media_type,storage_bucket,storage_path,
      visibility,moderation_status,status,capture_local_date,declared_byte_size,content_type)
    values(ids[i],owner_id,beach_id,'photo',case when i=2 then 'media-public' else 'media-private' end,
      owner_id||'/'||ids[i]||'.jpg',
      case when i=2 then 'public'::public.media_visibility else 'private'::public.media_visibility end,
      case when i=2 then 'approved'::public.moderation_status when i=7 then 'removed'::public.moderation_status else 'pending'::public.moderation_status end,
      case when i=6 then 'removed'::public.media_asset_status else 'ready'::public.media_asset_status end,
      current_date,1024,'image/jpeg');
    if i in (1,5) then
      insert into storage.objects(bucket_id,name,owner,owner_id,metadata)
      values('media-private',owner_id||'/'||ids[i]||'.jpg',owner_id,owner_id::text,'{"size":1024,"mimetype":"image/jpeg"}')
      returning id into object_id;
      -- Receipt setup only; publication lifecycle is outside this reporting fixture.
      insert into public.owner_media_publications(media_id,object_id,published_at,withdrawn_at)
      values(ids[i],object_id,now(),case when i=5 then now() else null end);
    end if;
  end loop;
  insert into public.footage_search_requests(id,surfer_id,beach_id,local_surf_date,approx_start_at,approx_end_at,consent_at)
  values(search_id,viewer_id,beach_id,current_date-1,(current_date-1)::timestamptz+interval '10 hours',
    (current_date-1)::timestamptz+interval '11 hours',now());
  insert into public.footage_candidates(id,surfer_id,media_asset_id,search_request_id,authorization_status,authorized_at,match_basis)
  values(candidate_id,viewer_id,ids[3],search_id,'visible_to_surfer',now(),'manual_test');

  select jsonb_agg(to_jsonb(m) order by m.id) into media_before from public.media_assets m where id=any(ids);
  select jsonb_agg(to_jsonb(p) order by p.media_id) into publications_before from public.owner_media_publications p where media_id=any(ids);
  if not public.public_media_eligible(ids[1]) or not public.public_media_eligible(ids[2]) then
    raise exception 'positive control: public fixtures must be eligible'; end if;
  for i in 3..7 loop
    if public.public_media_eligible(ids[i]) then raise exception 'negative fixture % unexpectedly public',i; end if;
  end loop;
  if not has_function_privilege('authenticated','public.submit_media_report(uuid,text,text)','EXECUTE') then
    raise exception 'authenticated reporting EXECUTE required'; end if;

  perform set_config('request.jwt.claim.sub',viewer_id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claims',json_build_object('sub',viewer_id,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  if public.is_moderator() or public.surfer_can_view_media(ids[1]) or not public.surfer_can_view_media(ids[3]) then
    raise exception 'positive control: viewer must be ordinary with only private fixture authorization'; end if;
  for i in 1..3 loop
    report := public.submit_media_report(ids[i],'  copyright concern  ','  synthetic details  ');
    if report.id is null or report.reporter_id is distinct from viewer_id or report.target_id is distinct from ids[i]
      or report.target_table is distinct from 'media_assets' or report.status is distinct from 'open'
      or report.reason is distinct from 'copyright concern' or report.details is distinct from 'synthetic details' then
      raise exception 'positive reporting control % failed',i; end if;
    if not exists(select 1 from public.moderation_reports where id=report.id) then raise exception 'report not persisted'; end if;
    if i=1 then first_report:=report.id; end if;
  end loop;
  -- Existing repeated-call behavior: a second report, not an idempotent retry.
  report := public.submit_media_report(ids[1],repeat('x',201),repeat('y',2001));
  if report.id=first_report or length(report.reason)<>200 or length(report.details)<>2000 then
    raise exception 'repeat/length behavior changed'; end if;
  report := public.submit_media_report(ids[1],'details blank','   ');
  if report.details is not null then raise exception 'blank details behavior changed'; end if;
  for i in 4..8 loop
    denied:=false;
    begin perform public.submit_media_report(ids[i],'synthetic concern');
    exception when sqlstate 'P0001' then
      if sqlerrm<>'media not found' then raise; end if; denied:=true;
    end;
    if not denied then raise exception 'unrelated/withdrawn/removed/missing % accepted',i; end if;
  end loop;
  denied:=false;
  begin perform public.submit_media_report(null,'synthetic concern');
  exception when sqlstate 'P0001' then if sqlerrm<>'media not found' then raise; end if; denied:=true; end;
  if not denied then raise exception 'null target accepted'; end if;
  foreach target in array array[ids[1],ids[8]] loop
    denied:=false;
    begin perform public.submit_media_report(target,'   ');
    exception when sqlstate 'P0001' then if sqlerrm<>'report reason is required' then raise; end if; denied:=true; end;
    if not denied then raise exception 'blank reason validation/order changed'; end if;
  end loop;
  -- Auth guard remains effective even when the SQL role may execute but JWT is absent.
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','{}',true);
  denied:=false;
  begin perform public.submit_media_report(ids[1],'synthetic concern');
  exception when sqlstate 'P0001' then if sqlerrm<>'authentication required' then raise; end if; denied:=true; end;
  if not denied then raise exception 'missing JWT accepted'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.role','anon',true);
  execute 'set local role anon';
  if not exists(select 1 from public.media_public_gallery where id=ids[1]) then raise exception 'anonymous discovery positive control failed'; end if;
  denied:=false;
  begin perform public.submit_media_report(ids[1],'synthetic concern');
  exception when insufficient_privilege then
    if anon_can_execute then raise; end if;
    denied:=true;
  when sqlstate 'P0001' then
    if not anon_can_execute or sqlerrm<>'authentication required' then raise; end if;
    denied:=true;
  end;
  if not denied then raise exception 'anon report accepted'; end if;
  execute 'reset role';

  -- Existing owner and moderator exceptions remain valid for unrelated private media.
  foreach target in array array[owner_id,moderator_id] loop
    perform set_config('request.jwt.claim.sub',target::text,true);
    perform set_config('request.jwt.claim.role','authenticated',true);
    perform set_config('request.jwt.claims',json_build_object('sub',target,'role','authenticated')::text,true);
    execute 'set local role authenticated';
    report:=public.submit_media_report(ids[4],'synthetic privileged report');
    if report.id is null or report.reporter_id is distinct from target then raise exception 'owner/moderator branch changed'; end if;
    execute 'reset role';
  end loop;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claim.role','',true);
  perform set_config('request.jwt.claims','{}',true);
  if (select count(*) from public.moderation_reports where target_id=any(ids))<>7 then
    raise exception 'unexpected report count (denial inserted or positive missing)'; end if;
  if media_before is distinct from (select jsonb_agg(to_jsonb(m) order by m.id) from public.media_assets m where id=any(ids))
    or publications_before is distinct from (select jsonb_agg(to_jsonb(p) order by p.media_id) from public.owner_media_publications p where media_id=any(ids)) then
    raise exception 'reports changed media moderation or publication'; end if;
  select jsonb_build_object('oid',p.oid,'owner',p.proowner,'acl',to_jsonb(p.proacl),
    'anon_execute',has_function_privilege('anon',p.oid,'EXECUTE'),
    'authenticated_execute',has_function_privilege('authenticated',p.oid,'EXECUTE'))
  into acl_after from pg_catalog.pg_proc p
  where p.oid='public.submit_media_report(uuid,text,text)'::regprocedure;
  if acl_before is distinct from acl_after then raise exception 'report fixture changed existing ACL'; end if;
  raise notice 'owner-publication reporting assertions passed; rolling back all synthetic rows';
end $$;
rollback;
