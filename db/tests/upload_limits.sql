-- Upload limits, draft expiry and publication limits. Synthetic fixtures; one transaction, rolled back.
begin;

insert into auth.users (id, aud, role, email) values
  ('63100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'limits-a@example.test'),
  ('63100000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'limits-b@example.test');

-- ---- drafts per account: the sixth is refused with 53400, another account is unaffected, a published item does not count.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"63100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  i integer;
begin
  for i in 1..5 loop
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values (('63100000-0000-4000-8001-00000000000' || i)::uuid, 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
            '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-00000000000' || i || '.jpg');
  end loop;
  begin
    insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
    values ('63100000-0000-4000-8001-000000000006', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
            '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-000000000006.jpg');
    raise exception 'FAIL: a sixth draft was accepted';
  exception when configuration_limit_exceeded then null; end;
end $$;
select set_config('request.jwt.claims', '{"sub":"63100000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$ begin
  insert into public.media (id, beach_id, captured_on, kind, content_type, storage_path)
  values ('63100000-0000-4000-8001-0000000000b1', 'dominical', date '2026-11-20', 'photo', 'image/jpeg',
          '63100000-0000-4000-8000-000000000002/63100000-0000-4000-8001-0000000000b1.jpg');
end $$;
reset role;

-- The first-publish cap has its own test below; here it is out of the way.
update beachhero_private.upload_limits set max_unproven_bytes = 3000000000;

-- ---- bytes: three 150 MB drafts fit, the fourth does not; a registered file refuses a second PUT early.
update public.media set content_type = 'video/mp4', kind = 'clip',
  storage_path = replace(storage_path, '.jpg', '.mp4')
 where id in ('63100000-0000-4000-8001-000000000001', '63100000-0000-4000-8001-000000000002',
              '63100000-0000-4000-8001-000000000003', '63100000-0000-4000-8001-000000000004');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"63100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
declare
  i integer;
  v_path text;
  v_admission text;
begin
  for i in 1..3 loop
    v_path := '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-00000000000' || i || '.mp4';
    if public.upload_admission(('63100000-0000-4000-8001-00000000000' || i)::uuid, 150000000) is distinct from 'ok' then
      raise exception 'FAIL: draft % was not admitted', i;
    end if;
    perform set_config('request.jwt.claims',
      json_build_object('sub', '63100000-0000-4000-8000-000000000001', 'role', 'authenticated', 'upload_path', v_path)::text, true);
    insert into storage.objects (id, bucket_id, name, owner, metadata)
    values (('63100000-0000-4000-8002-00000000000' || i)::uuid, 'media', v_path, '63100000-0000-4000-8000-000000000001',
            '{"size": 150000000, "mimetype": "video/mp4", "eTag": "\"x\""}');
  end loop;
  perform set_config('request.jwt.claims', '{"sub":"63100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  if public.upload_admission('63100000-0000-4000-8001-000000000001', 1000) is distinct from 'exists' then
    raise exception 'FAIL: a second PUT to a finished draft was not refused before writing';
  end if;
  if public.upload_admission('63100000-0000-4000-8001-000000000004', 150000000) is distinct from 'draft_bytes' then
    raise exception 'FAIL: the fourth 150 MB draft was admitted past the draft byte limit';
  end if;
  v_path := '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-000000000004.mp4';
  perform set_config('request.jwt.claims',
    json_build_object('sub', '63100000-0000-4000-8000-000000000001', 'role', 'authenticated', 'upload_path', v_path)::text, true);
  begin
    insert into storage.objects (id, bucket_id, name, owner, metadata)
    values ('63100000-0000-4000-8002-000000000004', 'media', v_path, '63100000-0000-4000-8000-000000000001',
            '{"size": 150000000, "mimetype": "video/mp4", "eTag": "\"x\""}');
    raise exception 'FAIL: the database accepted a file past the draft byte limit';
  exception when configuration_limit_exceeded then null; end;
  perform set_config('request.jwt.claims', '{"sub":"63100000-0000-4000-8000-000000000002","role":"authenticated"}', true);
  if public.upload_admission('63100000-0000-4000-8001-0000000000b1', 1000) is distinct from 'ok' then
    raise exception 'FAIL: another account was limited by this account''s bytes';
  end if;
  perform set_config('request.jwt.claims', '{"sub":"63100000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  if public.upload_admission('63100000-0000-4000-8001-0000000000b1', 1000) is distinct from 'not_found' then
    raise exception 'FAIL: admission answered for someone else''s draft';
  end if;
end $$;
reset role;

-- ---- account total: published originals count, renditions do not.
update public.media set status = 'published', published_at = now()
 where id in ('63100000-0000-4000-8001-000000000001', '63100000-0000-4000-8001-000000000002', '63100000-0000-4000-8001-000000000003');
update beachhero_private.upload_limits set max_account_bytes = 460000000;
do $$ begin
  -- 450 MB stored; a 5th draft of 20 MB would make 470 MB.
  if beachhero_private.upload_admission('63100000-0000-4000-8000-000000000001',
       '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-000000000005.jpg', 20000000) is distinct from 'account_bytes' then
    raise exception 'FAIL: the account byte limit was not enforced';
  end if;
  if beachhero_private.upload_admission('63100000-0000-4000-8000-000000000001',
       '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-000000000005.jpg', 5000000) is distinct from 'ok' then
    raise exception 'FAIL: a file inside the account limit was refused';
  end if;
end $$;
update beachhero_private.upload_limits set max_account_bytes = 3000000000;

-- ---- request roles cannot reach the limits, the expiry functions or the attempt log.
do $$
declare
  r text;
  f text;
begin
  foreach r in array array['anon', 'authenticated', 'beachhero_media_reader'] loop
    foreach f in array array['beachhero_private.stale_drafts(interval,integer)', 'beachhero_private.expire_draft_begin(uuid,interval)',
        'beachhero_private.expire_draft_files(uuid)', 'beachhero_private.expire_draft_file_removed(uuid,uuid)',
        'beachhero_private.expire_draft_finish(uuid)', 'beachhero_private.begin_publication_attempt(uuid,uuid)',
        'beachhero_private.finish_publication_attempt(uuid,uuid,text)', 'beachhero_private.upload_admission(uuid,text,bigint)'] loop
      if has_function_privilege(r, f, 'execute') then raise exception 'FAIL: % may execute %', r, f; end if;
    end loop;
    if has_table_privilege(r, 'beachhero_private.upload_limits', 'select') or has_table_privilege(r, 'beachhero_private.publication_attempts', 'select') then
      raise exception 'FAIL: % reads limits or attempts', r;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.upload_admission(uuid,bigint)', 'execute') then raise exception 'FAIL: anon admission'; end if;
  if has_function_privilege('beachhero_sweeper', 'beachhero_private.begin_publication_attempt(uuid,uuid)', 'execute')
     or has_function_privilege('beachhero_clip_verifier', 'beachhero_private.expire_draft_finish(uuid)', 'execute') then
    raise exception 'FAIL: a worker role holds another worker''s functions';
  end if;
end $$;

-- ---- draft expiry: only old drafts, only through the marked/files/removed/finish steps.
update public.media set created_at = now() - interval '3 days'
 where id in ('63100000-0000-4000-8001-000000000004', '63100000-0000-4000-8001-000000000005', '63100000-0000-4000-8001-000000000001');
insert into storage.objects (id, bucket_id, name, owner, metadata) values
  ('63100000-0000-4000-8002-000000000005', 'media', '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-000000000005.jpg',
   '63100000-0000-4000-8000-000000000001', '{"size": 100, "mimetype": "image/jpeg", "eTag": "\"x\""}');
set local role beachhero_sweeper;
do $$
declare
  v_ids uuid[];
  v_id uuid;
  v_file record;
begin
  select array_agg(media_id order by media_id) into v_ids from beachhero_private.stale_drafts(interval '48 hours');
  -- 001 is published (not a draft), 004 and 005 are stale drafts, 002/003 are published, 006 never existed, 00b1 is fresh.
  if v_ids is distinct from array['63100000-0000-4000-8001-000000000004', '63100000-0000-4000-8001-000000000005']::uuid[] then
    raise exception 'FAIL: stale drafts are %', v_ids;
  end if;
  if beachhero_private.expire_draft_begin('63100000-0000-4000-8001-0000000000b1', interval '48 hours') <> 'skip' then
    raise exception 'FAIL: a fresh draft was marked for expiry';
  end if;
  if beachhero_private.expire_draft_begin('63100000-0000-4000-8001-000000000001', interval '48 hours') <> 'skip' then
    raise exception 'FAIL: a published item was marked for expiry';
  end if;
  -- A window shorter than an hour is raised to an hour.
  if beachhero_private.expire_draft_begin('63100000-0000-4000-8001-0000000000b1', interval '1 second') <> 'skip' then
    raise exception 'FAIL: the one-hour floor was not applied';
  end if;
  begin
    perform beachhero_private.expire_draft_finish('63100000-0000-4000-8001-000000000005');
    raise exception 'FAIL: finish ran before the draft was marked';
  exception when object_not_in_prerequisite_state then null; end;
  foreach v_id in array v_ids loop
    if beachhero_private.expire_draft_begin(v_id, interval '48 hours') <> 'marked' then raise exception 'FAIL: not marked'; end if;
    if exists (select 1 from beachhero_private.expire_draft_files(v_id)) then
      begin
        perform beachhero_private.expire_draft_finish(v_id);
        raise exception 'FAIL: finish succeeded while a file remained';
      exception when object_not_in_prerequisite_state then null; end;
    end if;
    for v_file in select * from beachhero_private.expire_draft_files(v_id) loop
      if v_file.kind <> 'original' then raise exception 'FAIL: unexpected kind'; end if;
      if beachhero_private.expire_draft_file_removed(v_id, v_file.object_id) <> 'removed' then raise exception 'FAIL: not removed'; end if;
    end loop;
    if beachhero_private.expire_draft_finish(v_id) <> 'expired' then raise exception 'FAIL: not expired'; end if;
    if beachhero_private.expire_draft_finish(v_id) <> 'gone' then raise exception 'FAIL: a repeat was not harmless'; end if;
  end loop;
  begin
    perform beachhero_private.expire_draft_file_removed('63100000-0000-4000-8001-000000000002', '63100000-0000-4000-8002-000000000002');
    raise exception 'FAIL: a file of a published item was released';
  exception when no_data_found then null; end;
end $$;
reset role;
do $$ begin
  if exists (select 1 from public.media where id in ('63100000-0000-4000-8001-000000000004', '63100000-0000-4000-8001-000000000005'))
     or exists (select 1 from storage.objects where id = '63100000-0000-4000-8002-000000000005') then
    raise exception 'FAIL: expiry left rows behind';
  end if;
  if not exists (select 1 from public.media where id = '63100000-0000-4000-8001-000000000001')
     or not exists (select 1 from storage.objects where id = '63100000-0000-4000-8002-000000000001') then
    raise exception 'FAIL: expiry touched a published item';
  end if;
end $$;

-- ---- publication limits: one at a time, cooldown for media that failed for good, hourly cap.
set local role beachhero_clip_verifier;
do $$
declare
  a constant uuid := '63100000-0000-4000-8000-000000000001';
  b constant uuid := '63100000-0000-4000-8000-000000000002';
  m1 constant uuid := '63100000-0000-4000-8001-000000000001';
  m2 constant uuid := '63100000-0000-4000-8001-000000000002';
  i integer;
begin
  if beachhero_private.begin_publication_attempt(a, m1) <> 'ok' then raise exception 'FAIL: first attempt refused'; end if;
  if beachhero_private.begin_publication_attempt(a, m2) <> 'busy' then raise exception 'FAIL: two attempts at once for one account'; end if;
  if beachhero_private.begin_publication_attempt(b, m2) <> 'ok' then raise exception 'FAIL: another account was blocked by this one'; end if;
  perform beachhero_private.finish_publication_attempt(b, m2, 'published');
  perform beachhero_private.finish_publication_attempt(a, m1, 'unreadable');
  if beachhero_private.begin_publication_attempt(a, m1) <> 'cooldown' then raise exception 'FAIL: unreadable media had no cooldown'; end if;
  if beachhero_private.begin_publication_attempt(a, m2) <> 'ok' then raise exception 'FAIL: other media of the account was blocked'; end if;
  perform beachhero_private.finish_publication_attempt(a, m2, 'temporary');
  for i in 1..10 loop
    if beachhero_private.begin_publication_attempt(a, m2) <> 'ok' then raise exception 'FAIL: attempt % refused too early', i; end if;
    perform beachhero_private.finish_publication_attempt(a, m2, 'temporary');
  end loop;
  if beachhero_private.begin_publication_attempt(a, m2) <> 'rate' then raise exception 'FAIL: no hourly cap'; end if;
end $$;
reset role;

-- ---- an account that never published is capped at one clip; the first publish lifts the cap.
update beachhero_private.upload_limits set max_unproven_bytes = 150000000;
do $$ begin
  -- Account B has one draft and nothing published.
  if beachhero_private.upload_admission('63100000-0000-4000-8000-000000000002',
       '63100000-0000-4000-8000-000000000002/63100000-0000-4000-8001-0000000000b2.mp4', 150000000) is distinct from 'ok' then
    raise exception 'FAIL: one clip was refused for a new account';
  end if;
  if beachhero_private.upload_admission('63100000-0000-4000-8000-000000000002',
       '63100000-0000-4000-8000-000000000002/63100000-0000-4000-8001-0000000000b2.mp4', 150000001) is distinct from 'unproven_bytes' then
    raise exception 'FAIL: a new account stored more than one clip, or got the wrong answer';
  end if;
  -- Account A has published items: not capped by the first-publish rule.
  if beachhero_private.upload_admission('63100000-0000-4000-8000-000000000001',
       '63100000-0000-4000-8000-000000000001/63100000-0000-4000-8001-000000000007.jpg', 1000) is distinct from 'ok' then
    raise exception 'FAIL: a proven account was held to the first-publish cap';
  end if;
end $$;

select 'upload limits: all checks passed' as result;
rollback;
