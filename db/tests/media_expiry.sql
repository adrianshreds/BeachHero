-- Published media expiry: the stamp, the read-side gate, the job's database steps and guards.
-- Synthetic fixtures; one transaction, rolled back. The clock is "faked" by moving rows back in time
-- as the table owner (a superuser session), never by waiting.
--
-- Actors: P owner (proven), Q owner of one capture, V viewer, M moderator, S1/S2 voters.
-- Media of P unless noted, beach expiry-test, all photos 100 bytes unless noted:
--   X1 photo  expired          X2 clip  expired, 3 Shakas, original ~3 GB   Y  clip  expires 1 s after now, 1 Shaka
--   H  photo  hidden, expired  F  photo fresh                                D  draft
--   Q1 photo  (Q) expired      OD photo expired, owner deletes it first     E  photo expired, owner finishes mid-way
--   Z  photo  28 days old (forged date at the end)                          G  photo imported 100 days old
\ir ready_fixture.sql
begin;

insert into public.beaches (id, name) values ('expiry-test', 'Expiry test beach');
insert into auth.users (id, aud, role, email)
select id::uuid, 'authenticated', 'authenticated', 'expiry-' || right(id, 1) || '@example.test'
from unnest(array['65000000-0000-4000-8000-000000000001', '65000000-0000-4000-8000-000000000002',
  '65000000-0000-4000-8000-000000000003', '65000000-0000-4000-8000-000000000004',
  '65000000-0000-4000-8000-000000000005', '65000000-0000-4000-8000-000000000006']) as users(id);
update public.profiles set is_moderator = true where id = '65000000-0000-4000-8000-000000000003';

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"65000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.save_public_profile('tide_shooter', '') <> 'saved' then raise exception 'FAIL: fixture profile'; end if;
end $$;
reset role;

-- Rows as the publisher leaves them: published now (the trigger stamps expires_at).
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at,
  hidden_at, hidden_reason, quarantine_path)
select id::uuid, owner::uuid, 'expiry-test', date '2026-11-20', kind,
  case when kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
  owner || '/' || id || case when kind = 'clip' then '.mp4' else '.jpg' end,
  state, case when state <> 'draft' then now() end,
  case when state = 'hidden' then now() end, case when state = 'hidden' then 'Synthetic hide' end,
  case when state = 'hidden' then owner || '/' || id || '.hidden.jpg' end
from (values
  ('65000000-0000-4000-8001-000000000001', '65000000-0000-4000-8000-000000000001', 'photo', 'published'),
  ('65000000-0000-4000-8001-000000000002', '65000000-0000-4000-8000-000000000001', 'clip',  'published'),
  ('65000000-0000-4000-8001-000000000003', '65000000-0000-4000-8000-000000000001', 'clip',  'published'),
  ('65000000-0000-4000-8001-000000000004', '65000000-0000-4000-8000-000000000001', 'photo', 'hidden'),
  ('65000000-0000-4000-8001-000000000005', '65000000-0000-4000-8000-000000000001', 'photo', 'published'),
  ('65000000-0000-4000-8001-000000000006', '65000000-0000-4000-8000-000000000001', 'photo', 'draft'),
  ('65000000-0000-4000-8001-000000000007', '65000000-0000-4000-8000-000000000004', 'photo', 'published'),
  ('65000000-0000-4000-8001-000000000008', '65000000-0000-4000-8000-000000000001', 'photo', 'published'),
  ('65000000-0000-4000-8001-000000000009', '65000000-0000-4000-8000-000000000001', 'photo', 'published'),
  ('65000000-0000-4000-8001-00000000000a', '65000000-0000-4000-8000-000000000001', 'photo', 'published')
) as fixtures(id, owner, kind, state);
-- Originals (the hidden one under its quarantine name), then the public copies.
insert into storage.objects (id, bucket_id, name, owner, metadata)
select ('65000000-0000-4000-8002-' || right(m.id::text, 12))::uuid, 'media', coalesce(m.quarantine_path, m.storage_path), m.owner_id,
  jsonb_build_object('size', 100, 'mimetype', m.content_type, 'eTag', '"x"')
from public.media m where m.id::text like '65000000-0000-4000-8001-%';
update storage.objects set metadata = metadata || '{"size": 2999999000}' where id = '65000000-0000-4000-8002-000000000002';
select pg_temp.bh_ready(id) from public.media where id::text like '65000000-0000-4000-8001-%' and status <> 'draft';
insert into beachhero_private.shaka_reactions (account_id, media_id, reacted_at) values
  ('65000000-0000-4000-8000-000000000002', '65000000-0000-4000-8001-000000000002', now() - interval '1 hour'),
  ('65000000-0000-4000-8000-000000000005', '65000000-0000-4000-8001-000000000002', now() - interval '1 hour'),
  ('65000000-0000-4000-8000-000000000006', '65000000-0000-4000-8001-000000000002', now() - interval '1 hour'),
  ('65000000-0000-4000-8000-000000000002', '65000000-0000-4000-8001-000000000003', now() - interval '1 hour');
insert into public.reports (media_id, reporter_id, reason)
  values ('65000000-0000-4000-8001-000000000001', '65000000-0000-4000-8000-000000000002', 'spam');
insert into public.moderation_actions (media_id, media_owner_id, moderator_id, action, reason)
  values ('65000000-0000-4000-8001-000000000004', '65000000-0000-4000-8000-000000000001',
          '65000000-0000-4000-8000-000000000003', 'hide_media', 'Synthetic hide');

-- ---- 1. the stamp
do $$
declare
  f constant uuid := '65000000-0000-4000-8001-000000000005';
  v_before timestamptz;
begin
  -- Costa Rica rounding: the end of the calendar day of publication + 30 days, whatever the session zone.
  if beachhero_private.published_expiry('2026-12-07 15:00-06', 30) <> '2027-01-07 00:00-06'
     or beachhero_private.published_expiry('2026-12-07 23:59-06', 30) <> '2027-01-07 00:00-06'
     or beachhero_private.published_expiry('2026-12-08 00:00-06', 30) <> '2027-01-08 00:00-06'
     or beachhero_private.published_expiry('2026-12-07 05:30+00', 30) <> '2027-01-06 00:00-06' then
    raise exception 'FAIL: Costa Rica rounding';
  end if;
  if (select expires_at from public.media where id = f) is distinct from beachhero_private.published_expiry(now(), 30)
     or (select expires_at from public.media where id = f) < now() + interval '720 hours' then
    raise exception 'FAIL: a new publication was not stamped with its 30-day date';
  end if;
  if (select expires_at from public.media where id = '65000000-0000-4000-8001-000000000006') is not null then
    raise exception 'FAIL: a draft has an expiry date';
  end if;
  v_before := (select expires_at from public.media where id = f);
  update public.media set status = 'published', published_at = coalesce(published_at, now()) where id = f;
  update public.media set caption = 'Edited' where id = f;
  if (select expires_at from public.media where id = f) is distinct from v_before then
    raise exception 'FAIL: a re-publish or an edit moved the date';
  end if;
  begin
    update beachhero_private.upload_limits set published_retention_days = 29;
    raise exception 'FAIL: retention below 30 days was accepted';
  exception when check_violation then null; end;
end $$;

-- An app role has no column privilege, and even a definer function cannot shorten or clear the date
-- unless the session is a superuser's.
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"65000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  update public.media set expires_at = now() + interval '400 days' where id = '65000000-0000-4000-8001-000000000005';
  raise exception 'FAIL: the owner changed expires_at';
exception when insufficient_privilege then null; end $$;
reset role;
create function public.bh_test_move_expiry(p_id uuid, p_to timestamptz) returns void
language sql security definer set search_path = '' as $$
  update public.media set expires_at = p_to where id = p_id;
$$;
grant execute on function public.bh_test_move_expiry(uuid, timestamptz) to authenticated;
set local session authorization authenticated;
do $$ begin
  begin
    perform public.bh_test_move_expiry('65000000-0000-4000-8001-000000000005', now() + interval '720 hours');
    raise exception 'FAIL: a definer path brought the date forward';
  exception when insufficient_privilege then null; end;
  begin
    perform public.bh_test_move_expiry('65000000-0000-4000-8001-000000000005', null);
    raise exception 'FAIL: a definer path cleared the date';
  exception when insufficient_privilege then null; end;
end $$;
reset session authorization;
drop function public.bh_test_move_expiry(uuid, timestamptz);

do $$
declare
  g constant uuid := '65000000-0000-4000-8001-00000000000b';
  n constant uuid := '65000000-0000-4000-8001-00000000000c';
begin
  -- A row that arrives already old (an import) gets at least 7 days.
  insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
  values (g, '65000000-0000-4000-8000-000000000001', 'expiry-test', date '2026-08-20', 'photo', 'image/jpeg',
          '65000000-0000-4000-8000-000000000001/' || g || '.jpg', 'published', now() - interval '100 days');
  if (select expires_at from public.media where id = g) is distinct from now() + interval '168 hours' then
    raise exception 'FAIL: an imported old row was not given the 7-day floor';
  end if;
  begin
    update public.media set expires_at = published_at + interval '28 days' where id = g;
    raise exception 'FAIL: a date under 29 days after publication was accepted';
  exception when check_violation then null; end;
  -- The retention setting applies to items published afterwards.
  update beachhero_private.upload_limits set published_retention_days = 45;
  insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at)
  values (n, '65000000-0000-4000-8000-000000000001', 'expiry-test', date '2026-11-20', 'photo', 'image/jpeg',
          '65000000-0000-4000-8000-000000000001/' || n || '.jpg', 'published', now());
  if (select expires_at from public.media where id = n) is distinct from beachhero_private.published_expiry(now(), 45) then
    raise exception 'FAIL: the retention setting was not used';
  end if;
  update beachhero_private.upload_limits set published_retention_days = 30;
  delete from public.media where id in (g, n);
end $$;

-- ---- 2. rankings before the clock moves: X2 leads the week and the 12 hours.
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select media_id from public.landing_weekly_clips() where beach_id = 'expiry-test') is distinct from '65000000-0000-4000-8001-000000000002'
     or (select media_id from public.beach_shaka_highlight('expiry-test')) is distinct from '65000000-0000-4000-8001-000000000002' then
    raise exception 'FAIL: fixture leader';
  end if;
end $$;
reset role;

-- The fake clock: published 31 days ago; Y expires one second after this transaction's now().
update public.media set published_at = now() - interval '31 days', expires_at = now() - interval '1 second'
 where id in ('65000000-0000-4000-8001-000000000001', '65000000-0000-4000-8001-000000000002', '65000000-0000-4000-8001-000000000004',
              '65000000-0000-4000-8001-000000000007', '65000000-0000-4000-8001-000000000008', '65000000-0000-4000-8001-000000000009');
update public.media set published_at = now() - interval '31 days', expires_at = now() + interval '1 second'
 where id = '65000000-0000-4000-8001-000000000003';
update public.media set published_at = now() - interval '28 days', expires_at = now() + interval '2 days'
 where id = '65000000-0000-4000-8001-00000000000a';

-- ---- 3. the read-side gate, before any job ran
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
declare
  x1 constant uuid := '65000000-0000-4000-8001-000000000001';
  x2 constant uuid := '65000000-0000-4000-8001-000000000002';
  y constant uuid := '65000000-0000-4000-8001-000000000003';
  v_profile jsonb;
begin
  if exists (select 1 from public.media where id in (x1, x2)) or not exists (select 1 from public.media where id = y) then
    raise exception 'FAIL: guest row visibility at the expiry instant';
  end if;
  if exists (select 1 from public.media_delivery_target(x1)) or exists (select 1 from public.media_delivery_target(x2))
     or (select state from public.media_delivery_target(y)) is distinct from 'ready' then
    raise exception 'FAIL: delivery of an expired item (or not of a live one)';
  end if;
  if public.media_public_ready(x1) or not public.media_public_ready(y) then
    raise exception 'FAIL: readiness of an expired item';
  end if;
  if exists (select 1 from public.public_gallery('expiry-test', date '2026-11-20') where id in (x1, x2))
     or not exists (select 1 from public.public_gallery('expiry-test', date '2026-11-20') where id = y) then
    raise exception 'FAIL: gallery';
  end if;
  if exists (select 1 from public.latest_public_captures(50) where id in (x1, x2))
     or not exists (select 1 from public.latest_public_captures(50) where id = y) then
    raise exception 'FAIL: latest captures';
  end if;
  if exists (select 1 from public.capture_shakas(x2)) or not exists (select 1 from public.capture_shakas(y)) then
    raise exception 'FAIL: Shaka summary';
  end if;
  if (select media_id from public.landing_weekly_clips() where beach_id = 'expiry-test') is distinct from y
     or (select media_id from public.beach_shaka_highlight('expiry-test')) is distinct from y then
    raise exception 'FAIL: an expired leader still wins a ranking';
  end if;
  select captures into v_profile from public.public_profile('tide_shooter');
  if v_profile @> jsonb_build_array(jsonb_build_object('id', x1)) or not v_profile @> jsonb_build_array(jsonb_build_object('id', y)) then
    raise exception 'FAIL: profile feed';
  end if;
  if exists (select 1 from public.public_profile('tide_shooter', p_credit_capture => x1))
     or exists (select 1 from public.capture_profile_credit(x1)) or not exists (select 1 from public.capture_profile_credit(y)) then
    raise exception 'FAIL: profile credit';
  end if;
end $$;
reset role;
set local role beachhero_media_reader;
do $$ begin
  if public.media_delivery_path_is_published('65000000-0000-4000-8000-000000000001/rendition-65000000-0000-4000-8001-000000000002.mp4')
     or not public.media_delivery_path_is_published('65000000-0000-4000-8000-000000000001/rendition-65000000-0000-4000-8001-000000000003.mp4') then
    raise exception 'FAIL: the media reader would serve an expired rendition';
  end if;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"65000000-0000-4000-8000-000000000005"}', true);
do $$
declare
  x1 constant uuid := '65000000-0000-4000-8001-000000000001';
  x2 constant uuid := '65000000-0000-4000-8001-000000000002';
begin
  if exists (select 1 from public.media where id = x1) or exists (select 1 from public.media_viewer_state(x1))
     or public.media_is_reportable(x2) then
    raise exception 'FAIL: a signed-in visitor still sees an expired item';
  end if;
  if exists (select 1 from public.set_capture_shaka(x1, true)) then raise exception 'FAIL: Shaka on an expired item'; end if;
  begin
    insert into public.reports (media_id, reason) values (x2, 'spam');
    raise exception 'FAIL: a report on an expired item was accepted';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"65000000-0000-4000-8000-000000000001"}', true);
do $$
declare
  x1 constant uuid := '65000000-0000-4000-8001-000000000001';
  y constant uuid := '65000000-0000-4000-8001-000000000003';
begin
  if (select expired from public.own_media() where id = x1) is not true or (select expired from public.own_media() where id = y) is not false
     or (select expires_at from public.own_media() where id = '65000000-0000-4000-8001-000000000006') is not null then
    raise exception 'FAIL: the owner''s list does not say what expired';
  end if;
  if (select is_owner from public.media_viewer_state(x1)) is not true
     or (select expires_at from public.media where id = x1) is distinct from now() - interval '1 second' then
    raise exception 'FAIL: the owner lost sight of an item that is being removed';
  end if;
  if exists (select 1 from public.media_delivery_target(x1)) then raise exception 'FAIL: the owner is served an expired item'; end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from beachhero_private.shaka_reactions where media_id = '65000000-0000-4000-8001-000000000001') then
    raise exception 'FAIL: a Shaka was recorded on an expired item';
  end if;
end $$;

-- ---- 4. quotas before the job: P is at its account total, Q is proven.
do $$ begin
  if beachhero_private.upload_admission('65000000-0000-4000-8000-000000000001',
       '65000000-0000-4000-8000-000000000001/65000000-0000-4000-8001-0000000000f1.jpg', 5000) is distinct from 'account_bytes'
     or beachhero_private.upload_admission('65000000-0000-4000-8000-000000000004',
       '65000000-0000-4000-8000-000000000004/65000000-0000-4000-8001-0000000000f2.mp4', 150000001) is distinct from 'ok' then
    raise exception 'FAIL: quota fixture';
  end if;
end $$;

-- ---- 5. privileges
do $$
declare
  r text;
  f text;
  fns constant text[] := array['beachhero_private.due_published_media(integer,timestamptz,uuid)', 'beachhero_private.expiry_overview()',
    'beachhero_private.expire_media_begin(uuid)', 'beachhero_private.expire_media_files(uuid)',
    'beachhero_private.expire_media_file_removed(uuid,uuid)', 'beachhero_private.expire_media_finish(uuid)'];
begin
  foreach r in array array['anon', 'authenticated', 'beachhero_media_reader', 'beachhero_clip_verifier',
      'beachhero_profile_avatar_writer', 'beachhero_identity_bridge', 'beachhero_legacy_backfill'] loop
    foreach f in array fns || array['beachhero_private.media_expiry_due(text,timestamptz,timestamptz)',
        'beachhero_private.published_expiry(timestamptz,integer)', 'beachhero_private.media_expiry_stamp()'] loop
      if has_function_privilege(r, f, 'execute') then raise exception 'FAIL: % may execute %', r, f; end if;
    end loop;
    if has_column_privilege(r, 'public.media', 'expires_at', 'update') or has_column_privilege(r, 'public.media', 'expires_at', 'insert') then
      raise exception 'FAIL: % may write expires_at', r;
    end if;
  end loop;
  foreach f in array fns loop
    if not has_function_privilege('beachhero_sweeper', f, 'execute') then raise exception 'FAIL: sweeper lacks %', f; end if;
  end loop;
  if has_table_privilege('beachhero_sweeper', 'public.media', 'select') or has_table_privilege('beachhero_sweeper', 'public.media', 'update')
     or has_table_privilege('beachhero_sweeper', 'public.media', 'delete') or has_table_privilege('beachhero_sweeper', 'storage.objects', 'delete')
     or has_table_privilege('beachhero_sweeper', 'beachhero_private.upload_limits', 'update') then
    raise exception 'FAIL: the sweeper reaches tables directly';
  end if;
  if not has_column_privilege('anon', 'public.media', 'expires_at', 'select')
     or not has_column_privilege('authenticated', 'public.media', 'expires_at', 'select') then
    raise exception 'FAIL: the date is not readable';
  end if;
end $$;

-- ---- 6. the job's steps
-- X1's date passed two days ago: it is overdue (the page promise is broken). Another due item passed 30 hours
-- ago (a late daily run on a UTC host): due, not yet overdue. The others are only due.
update public.media set expires_at = now() - interval '2 days' where id = '65000000-0000-4000-8001-000000000001';
update public.media set expires_at = now() - interval '30 hours'
 where id = (select media_id from beachhero_private.due_published_media(500)
              where media_id <> '65000000-0000-4000-8001-000000000001' order by media_id limit 1);
set local role beachhero_sweeper;
do $$
declare
  v_first uuid[];
  v_rest uuid[];
  v_last record;
begin
  if (select overdue from beachhero_private.expiry_overview()) <> 1 then
    raise exception 'FAIL: overdue count %', (select overdue from beachhero_private.expiry_overview());
  end if;
  -- Paging by cursor walks the whole due set once, in order, with no repeats.
  select array_agg(media_id order by expires_at, media_id) into v_first from beachhero_private.due_published_media(4);
  select expires_at, media_id into v_last from beachhero_private.due_published_media(4) order by expires_at desc, media_id desc limit 1;
  select array_agg(media_id order by expires_at, media_id) into v_rest from beachhero_private.due_published_media(4, v_last.expires_at, v_last.media_id);
  if cardinality(v_first) <> 4 or cardinality(v_rest) <> 2 or v_first && v_rest
     or (select array_agg(x order by x) from unnest(v_first || v_rest) x) is distinct from
        (select array_agg(media_id order by media_id) from beachhero_private.due_published_media(500)) then
    raise exception 'FAIL: cursor paging % then %', v_first, v_rest;
  end if;
end $$;
do $$
declare
  x1 constant uuid := '65000000-0000-4000-8001-000000000001';
  x2 constant uuid := '65000000-0000-4000-8001-000000000002';
  y constant uuid := '65000000-0000-4000-8001-000000000003';
  h constant uuid := '65000000-0000-4000-8001-000000000004';
  f constant uuid := '65000000-0000-4000-8001-000000000005';
  d constant uuid := '65000000-0000-4000-8001-000000000006';
  q1 constant uuid := '65000000-0000-4000-8001-000000000007';
  z constant uuid := '65000000-0000-4000-8001-00000000000a';
  expected constant uuid[] := array['65000000-0000-4000-8001-000000000001', '65000000-0000-4000-8001-000000000002',
    '65000000-0000-4000-8001-000000000004', '65000000-0000-4000-8001-000000000007', '65000000-0000-4000-8001-000000000008',
    '65000000-0000-4000-8001-000000000009']::uuid[];
  v_ids uuid[];
  v_zone text;
begin
  if (select row(due, total) from beachhero_private.expiry_overview()) is distinct from row(6::bigint, 9::bigint) then
    raise exception 'FAIL: overview %', (select row(due, total) from beachhero_private.expiry_overview());
  end if;
  -- The due set does not depend on the session time zone.
  foreach v_zone in array array['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles', 'America/Costa_Rica'] loop
    perform set_config('timezone', v_zone, true);
    select array_agg(media_id order by media_id) into v_ids from beachhero_private.due_published_media(500);
    if v_ids is distinct from expected then raise exception 'FAIL: due set in % is %', v_zone, v_ids; end if;
  end loop;
  perform set_config('timezone', 'UTC', true);
  if (select count(*) from beachhero_private.due_published_media(2)) <> 2 then raise exception 'FAIL: limit'; end if;
  if (select file_kinds from beachhero_private.due_published_media(500) where media_id = h) is distinct from array['original', 'rendition']
     or (select file_kinds from beachhero_private.due_published_media(500) where media_id = x1) is distinct from array['original', 'rendition'] then
    raise exception 'FAIL: listed file kinds';
  end if;
  -- Not due: one second before expiry, fresh, draft, 28 days old, unknown.
  if beachhero_private.expire_media_begin(y) <> 'skip' or beachhero_private.expire_media_begin(f) <> 'skip'
     or beachhero_private.expire_media_begin(d) <> 'skip' or beachhero_private.expire_media_begin(z) <> 'skip'
     or beachhero_private.expire_media_begin('65000000-0000-4000-8001-0000000000ff') <> 'gone' then
    raise exception 'FAIL: an item that is not due was marked';
  end if;
  if exists (select 1 from beachhero_private.expire_media_files(y)) then raise exception 'FAIL: files of a live item listed'; end if;
  begin
    perform beachhero_private.expire_media_file_removed(y, '65000000-0000-4000-8002-000000000003');
    raise exception 'FAIL: a file of a live item was released';
  exception when no_data_found then null; end;
  begin
    perform beachhero_private.expire_media_finish(x1);
    raise exception 'FAIL: finish ran before the item was marked';
  exception when object_not_in_prerequisite_state then null; end;
end $$;
reset role;
do $$ begin
  if exists (select 1 from public.media where id = '65000000-0000-4000-8001-000000000003' and deleting_at is not null) then
    raise exception 'FAIL: a skipped item was marked';
  end if;
end $$;

-- OD: the owner deleted it before the job looked (files, registry rows, row gone).
delete from storage.objects where name like '65000000-0000-4000-8000-000000000001/%65000000-0000-4000-8001-000000000008%';
delete from public.media where id = '65000000-0000-4000-8001-000000000008';

set local role beachhero_sweeper;
do $$
declare
  v_id uuid;
  v_file record;
begin
  if beachhero_private.expire_media_begin('65000000-0000-4000-8001-000000000008') <> 'gone' then
    raise exception 'FAIL: an item the owner deleted first is not gone';
  end if;
  foreach v_id in array array['65000000-0000-4000-8001-000000000001', '65000000-0000-4000-8001-000000000002',
      '65000000-0000-4000-8001-000000000004', '65000000-0000-4000-8001-000000000007']::uuid[] loop
    if beachhero_private.expire_media_begin(v_id) <> 'marked' then raise exception 'FAIL: % not marked', v_id; end if;
    if beachhero_private.expire_media_begin(v_id) <> 'marked' then raise exception 'FAIL: a repeated mark failed'; end if;
    begin
      perform beachhero_private.expire_media_finish(v_id);
      raise exception 'FAIL: finish succeeded while a file remained';
    exception when object_not_in_prerequisite_state then null; end;
    for v_file in select * from beachhero_private.expire_media_files(v_id) loop
      if beachhero_private.expire_media_file_removed(v_id, v_file.object_id) <> 'removed' then raise exception 'FAIL: not removed'; end if;
      if beachhero_private.expire_media_file_removed(v_id, v_file.object_id) <> 'absent' then raise exception 'FAIL: repeat not absent'; end if;
    end loop;
    if beachhero_private.expire_media_finish(v_id) <> 'expired' then raise exception 'FAIL: % not expired', v_id; end if;
    if beachhero_private.expire_media_finish(v_id) <> 'gone' or beachhero_private.expire_media_begin(v_id) <> 'gone'
       or beachhero_private.expire_media_file_removed(v_id, gen_random_uuid()) <> 'gone' then
      raise exception 'FAIL: a repeat was not harmless';
    end if;
  end loop;
  -- E: marked, then the owner (or an account deletion) finishes the item first.
  if beachhero_private.expire_media_begin('65000000-0000-4000-8001-000000000009') <> 'marked' then raise exception 'FAIL: E not marked'; end if;
end $$;
reset role;
delete from storage.objects where name like '65000000-0000-4000-8000-000000000001/%65000000-0000-4000-8001-000000000009%';
delete from public.media where id = '65000000-0000-4000-8001-000000000009';
set local role beachhero_sweeper;
do $$ begin
  if beachhero_private.expire_media_file_removed('65000000-0000-4000-8001-000000000009', '65000000-0000-4000-8002-000000000009') <> 'gone'
     or beachhero_private.expire_media_finish('65000000-0000-4000-8001-000000000009') <> 'gone' then
    raise exception 'FAIL: an item finished by someone else mid-way is not gone';
  end if;
  -- A second run finds nothing.
  if exists (select 1 from beachhero_private.due_published_media(500))
     or (select due from beachhero_private.expiry_overview()) <> 0 then
    raise exception 'FAIL: a second run is not a no-op';
  end if;
end $$;
reset role;

-- ---- 7. after the job
do $$
declare
  gone constant uuid[] := array['65000000-0000-4000-8001-000000000001', '65000000-0000-4000-8001-000000000002',
    '65000000-0000-4000-8001-000000000004', '65000000-0000-4000-8001-000000000007']::uuid[];
begin
  if exists (select 1 from public.media where id = any (gone))
     or exists (select 1 from beachhero_private.media_renditions where media_id = any (gone))
     or exists (select 1 from beachhero_private.shaka_reactions where media_id = any (gone))
     or exists (select 1 from public.reports where media_id = any (gone))
     or exists (select 1 from storage.objects where id in (select ('65000000-0000-4000-8002-' || right(g::text, 12))::uuid from unnest(gone) g))
     or exists (select 1 from storage.objects o, unnest(gone) g where o.name like '%/rendition-' || g || '.%') then
    raise exception 'FAIL: expiry left rows behind';
  end if;
  if not exists (select 1 from public.moderation_actions where media_id = '65000000-0000-4000-8001-000000000004') then
    raise exception 'FAIL: the moderation audit row went with the item';
  end if;
  if (select count(*) from public.media where id in ('65000000-0000-4000-8001-000000000003', '65000000-0000-4000-8001-000000000005',
        '65000000-0000-4000-8001-000000000006', '65000000-0000-4000-8001-00000000000a')) <> 4
     or not exists (select 1 from storage.objects where id = '65000000-0000-4000-8002-000000000003') then
    raise exception 'FAIL: expiry touched an item that was not due';
  end if;
  -- Space is free again; Q, whose only publication expired, is a first-time publisher again.
  if beachhero_private.upload_admission('65000000-0000-4000-8000-000000000001',
       '65000000-0000-4000-8000-000000000001/65000000-0000-4000-8001-0000000000f1.jpg', 5000) is distinct from 'ok' then
    raise exception 'FAIL: expiry did not free the account total';
  end if;
  if beachhero_private.upload_admission('65000000-0000-4000-8000-000000000004',
       '65000000-0000-4000-8000-000000000004/65000000-0000-4000-8001-0000000000f2.mp4', 150000001) is distinct from 'unproven_bytes' then
    raise exception 'FAIL: first-publish cap after the last publication expired';
  end if;
end $$;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if (select media_id from public.landing_weekly_clips() where beach_id = 'expiry-test') is distinct from '65000000-0000-4000-8001-000000000003'
     or (select media_id from public.beach_shaka_highlight('expiry-test')) is distinct from '65000000-0000-4000-8001-000000000003' then
    raise exception 'FAIL: rankings after the job';
  end if;
end $$;
reset role;

-- ---- 8. a forged date on a 28-day-old item: even without the table check, the functions refuse it.
alter table public.media drop constraint media_expiry_floor;
update public.media set expires_at = now() - interval '1 hour' where id = '65000000-0000-4000-8001-00000000000a';
set local role beachhero_sweeper;
do $$ begin
  if exists (select 1 from beachhero_private.due_published_media(500))
     or (select due from beachhero_private.expiry_overview()) <> 0
     or beachhero_private.expire_media_begin('65000000-0000-4000-8001-00000000000a') <> 'skip' then
    raise exception 'FAIL: a 28-day-old item with a forged date is due';
  end if;
end $$;
reset role;

select 'published media expiry: all checks passed' as result;
rollback;
