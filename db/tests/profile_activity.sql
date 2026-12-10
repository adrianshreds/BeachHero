-- HERO-16 / HERO-34: Lifetime Shakas and 30-day capture activity (photos and clips). Synthetic fixtures; one transaction, rolled back.
-- The clock is "faked" by moving rows back in time as the table owner (a superuser session).
--
-- Actors: P owner (profile tide_counter), V1..V3 voters (…02, …03, …04), M moderator (…05).
-- Media of P, beach activity-test. "Day 0" is today in Costa Rica, "day -29" the first day of the window.
--   C1 clip  day 0, at Costa Rica midnight, 2 Shakas (V1, V2)   C2 clip  day -29 at midnight, 1 Shaka (V1)
--   C3 clip  day -30, 1 second before the window, 1 Shaka (V2)   C4 photo day 0, 3 Shakas (V1, V2, V3)
--   C5 clip  day -1, hidden, 1 Shaka (V3)                        C6 clip  day -2, the owner is deleting it, 1 Shaka (V1)
--   C7 clip  day -3, no public copy (legacy)                     C8 clip  day -1, public copy file missing
--   C9 clip  draft                                               CA photo 40 days old, 1 Shaka (V2), expires in the test
--   CB clip  50 days old, hidden, 1 Shaka (V1), expires hidden
\ir ready_fixture.sql
begin;

insert into public.beaches (id, name) values ('activity-test', 'Activity test beach');
insert into auth.users (id, aud, role, email)
select id::uuid, 'authenticated', 'authenticated', 'activity-' || right(id, 1) || '@example.test'
from unnest(array['66000000-0000-4000-8000-000000000001', '66000000-0000-4000-8000-000000000002',
  '66000000-0000-4000-8000-000000000003', '66000000-0000-4000-8000-000000000004',
  '66000000-0000-4000-8000-000000000005']) as users(id);
update public.profiles set is_moderator = true where id = '66000000-0000-4000-8000-000000000005';

-- Privilege boundary: no app role reads the archive or calls its helpers.
do $$ begin
  if has_table_privilege('anon', 'beachhero_private.profile_shaka_archive', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'beachhero_private.profile_shaka_archive', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('beachhero_media_reader', 'beachhero_private.profile_shaka_archive', 'SELECT')
    or has_table_privilege('beachhero_sweeper', 'beachhero_private.profile_shaka_archive', 'SELECT,INSERT,UPDATE,DELETE')
    or has_function_privilege('anon', 'beachhero_private.media_counts_toward_activity(text,timestamptz,timestamptz,timestamptz,uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'beachhero_private.activity_day(timestamptz)', 'EXECUTE')
    or has_function_privilege('authenticated', 'beachhero_private.expire_media_finish(uuid)', 'EXECUTE')
    or not has_function_privilege('beachhero_sweeper', 'beachhero_private.expire_media_finish(uuid)', 'EXECUTE')
    or not has_function_privilege('anon', 'public.public_profile(text,date,timestamptz,uuid,uuid,date,timestamptz,uuid)', 'EXECUTE')
  then raise exception 'FAIL: activity privilege boundary'; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'beachhero_private'
               and table_name = 'profile_shaka_archive' and column_name not in ('account_id', 'shakas')) then
    raise exception 'FAIL: the archive keeps more than an account and a number';
  end if;
  -- Costa Rica day, whatever the session zone.
  set local timezone = 'Pacific/Kiritimati';
  if beachhero_private.activity_day('2026-12-07 05:59:59+00') <> date '2026-12-06'
     or beachhero_private.activity_day('2026-12-07 06:00+00') <> date '2026-12-07' then
    raise exception 'FAIL: activity day is not the Costa Rica day';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"66000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.save_public_profile('tide_counter', '') <> 'saved' then raise exception 'FAIL: fixture profile'; end if;
end $$;
reset role;

create function public.bh_test_cr_midnight(p_days_ago integer) returns timestamptz language sql stable as $$
  select (((now() at time zone 'America/Costa_Rica')::date - p_days_ago)::timestamp at time zone 'America/Costa_Rica');
$$;
insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at,
  hidden_at, hidden_reason, caption)
select id::uuid, '66000000-0000-4000-8000-000000000001', 'activity-test', date '2026-11-20', kind,
  case when kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
  '66000000-0000-4000-8000-000000000001/' || id || case when kind = 'clip' then '.mp4' else '.jpg' end,
  state, published, case when state = 'hidden' then now() end, case when state = 'hidden' then 'Synthetic hide' end,
  'Synthetic ' || right(id, 2)
from (values
  ('66000000-0000-4000-8001-000000000001', 'clip',  'published', public.bh_test_cr_midnight(0)),
  ('66000000-0000-4000-8001-000000000002', 'clip',  'published', public.bh_test_cr_midnight(29)),
  ('66000000-0000-4000-8001-000000000003', 'clip',  'published', public.bh_test_cr_midnight(29) - interval '1 second'),
  ('66000000-0000-4000-8001-000000000004', 'photo', 'published', public.bh_test_cr_midnight(0)),
  ('66000000-0000-4000-8001-000000000005', 'clip',  'hidden',    public.bh_test_cr_midnight(1)),
  ('66000000-0000-4000-8001-000000000006', 'clip',  'published', public.bh_test_cr_midnight(2)),
  ('66000000-0000-4000-8001-000000000007', 'clip',  'published', public.bh_test_cr_midnight(3)),
  ('66000000-0000-4000-8001-000000000008', 'clip',  'published', public.bh_test_cr_midnight(1) + interval '1 hour'),
  ('66000000-0000-4000-8001-000000000009', 'clip',  'draft',     null),
  ('66000000-0000-4000-8001-00000000000a', 'photo', 'published', now() - interval '40 days'),
  ('66000000-0000-4000-8001-00000000000b', 'clip',  'hidden',    now() - interval '50 days')
) as fixtures(id, kind, state, published);
insert into storage.objects (id, bucket_id, name, owner, metadata)
select ('66000000-0000-4000-8002-' || right(m.id::text, 12))::uuid, 'media', m.storage_path, m.owner_id,
  jsonb_build_object('size', 100, 'mimetype', m.content_type, 'eTag', '"x"')
from public.media m where m.id::text like '66000000-0000-4000-8001-%';
select pg_temp.bh_ready(id) from public.media
  where id::text like '66000000-0000-4000-8001-%' and status <> 'draft' and id <> '66000000-0000-4000-8001-000000000007';
-- C8: the public copy's file went missing (damaged), so it cannot be opened.
delete from storage.objects o using beachhero_private.media_renditions r
  where r.media_id = '66000000-0000-4000-8001-000000000008' and o.id = r.object_id;
update public.media set deleting_at = now() where id = '66000000-0000-4000-8001-000000000006';
insert into beachhero_private.shaka_reactions (account_id, media_id) values
  ('66000000-0000-4000-8000-000000000002', '66000000-0000-4000-8001-000000000001'),
  ('66000000-0000-4000-8000-000000000003', '66000000-0000-4000-8001-000000000001'),
  ('66000000-0000-4000-8000-000000000002', '66000000-0000-4000-8001-000000000002'),
  ('66000000-0000-4000-8000-000000000003', '66000000-0000-4000-8001-000000000003'),
  ('66000000-0000-4000-8000-000000000002', '66000000-0000-4000-8001-000000000004'),
  ('66000000-0000-4000-8000-000000000003', '66000000-0000-4000-8001-000000000004'),
  ('66000000-0000-4000-8000-000000000004', '66000000-0000-4000-8001-000000000004'),
  ('66000000-0000-4000-8000-000000000004', '66000000-0000-4000-8001-000000000005'),
  ('66000000-0000-4000-8000-000000000002', '66000000-0000-4000-8001-000000000006'),
  ('66000000-0000-4000-8000-000000000003', '66000000-0000-4000-8001-00000000000a'),
  ('66000000-0000-4000-8000-000000000002', '66000000-0000-4000-8001-00000000000b');

-- Test-only readers of the public answer, run as anon.
create function public.bh_test_lifetime() returns bigint language sql as $$
  select lifetime_shakas from public.public_profile('tide_counter');
$$;
create function public.bh_test_day(p_days_ago integer) returns jsonb language sql as $$
  select d from public.public_profile('tide_counter') p, jsonb_array_elements(p.activity) d
  where d->>'day' = (((now() at time zone 'America/Costa_Rica')::date) - p_days_ago)::text;
$$;
create function public.bh_test_window_clips() returns bigint language sql as $$
  select coalesce(sum((d->>'clips')::int), 0) from public.public_profile('tide_counter') p, jsonb_array_elements(p.activity) d;
$$;
grant execute on function public.bh_test_lifetime(), public.bh_test_day(integer), public.bh_test_window_clips()
  to anon, authenticated;

-- ---- 1. what counts, and the window's two edges
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$
declare
  v jsonb;
  v_today date := (now() at time zone 'America/Costa_Rica')::date;
begin
  -- C1 2 + C2 1 + C3 1 + C4 3 + C8 0 + CA 1 = 8. Not C5/CB (hidden), C6 (owner deleting), C7 (no public copy).
  if public.bh_test_lifetime() <> 8 then raise exception 'FAIL: lifetime %, expected 8', public.bh_test_lifetime(); end if;
  if (select activity_today from public.public_profile('tide_counter')) <> v_today then
    raise exception 'FAIL: activity day is not today in Costa Rica';
  end if;
  -- Captures in the window: C1 clip and C4 photo (day 0), C2 (day -29), C8 (day -1, counted, not openable). Not C3 (day -30).
  if public.bh_test_window_clips() <> 4 then raise exception 'FAIL: % captures in the window, expected 4', public.bh_test_window_clips(); end if;
  if (select jsonb_agg(d->>'day') from public.public_profile('tide_counter') p, jsonb_array_elements(p.activity) d)
     <> jsonb_build_array((v_today - 29)::text, (v_today - 1)::text, v_today::text) then
    raise exception 'FAIL: window days %', (select activity from public.public_profile('tide_counter'));
  end if;
  if public.bh_test_day(30) is not null then raise exception 'FAIL: the day before the window was listed'; end if;
  -- Day 0: the photo C4 and the clip C1, both counted and listed, by published_at desc, id desc (same instant, so id).
  v := public.bh_test_day(0);
  if (v->>'clips')::int <> 2 or (v->>'playable')::int <> 2 or jsonb_array_length(v->'available') <> 2
     or (select jsonb_agg(a->>'id') from jsonb_array_elements(v->'available') a)
        <> jsonb_build_array('66000000-0000-4000-8001-000000000004', '66000000-0000-4000-8001-000000000001')
     or v->'available'->0->>'beach' <> 'Activity test beach'
     or v->'available'->0->>'caption' <> 'Synthetic 04'
     or v->'available'->1->>'caption' <> 'Synthetic 01'
     or (select array_agg(k order by k collate "C") from jsonb_object_keys(v->'available'->0) k) <> array['beach','caption','captured_on','id','published_at']
     or (select array_agg(k order by k collate "C") from jsonb_object_keys(v) k) <> array['after','available','clips','day','more','playable']
  then raise exception 'FAIL: today''s entry %', v; end if;
  if public.bh_test_day(29)->'available'->0->>'id' <> '66000000-0000-4000-8001-000000000002' then
    raise exception 'FAIL: first day of the window';
  end if;
  v := public.bh_test_day(1);
  if (v->>'clips')::int <> 1 or v->'available' <> '[]'::jsonb then raise exception 'FAIL: damaged clip entry %', v; end if;
end $$;

-- ---- 2. unlike, retries and republish
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"66000000-0000-4000-8000-000000000002"}', true);
do $$ begin
  perform public.set_capture_shaka('66000000-0000-4000-8001-000000000001', false);
  if public.bh_test_lifetime() <> 7 then raise exception 'FAIL: unlike did not lower the total'; end if;
  perform public.set_capture_shaka('66000000-0000-4000-8001-000000000001', true);
  perform public.set_capture_shaka('66000000-0000-4000-8001-000000000001', true);
  if public.bh_test_lifetime() <> 8 then raise exception 'FAIL: a repeated Shaka counted twice'; end if;
  -- A hidden or deleting capture accepts no new Shaka, so the total cannot move through it.
  perform public.set_capture_shaka('66000000-0000-4000-8001-000000000005', true);
  perform public.set_capture_shaka('66000000-0000-4000-8001-000000000006', true);
  if public.bh_test_lifetime() <> 8 then raise exception 'FAIL: hidden or deleting capture changed the total'; end if;
end $$;
reset role;
update public.media set status = 'published', published_at = coalesce(published_at, now())
  where id = '66000000-0000-4000-8001-000000000002';
set local role anon;
do $$ begin
  if public.bh_test_window_clips() <> 4 or (public.bh_test_day(29)->>'clips')::int <> 1 then
    raise exception 'FAIL: republishing moved or doubled a clip';
  end if;
end $$;
reset role;

-- ---- 3. expiry archives the Shaka count exactly once; a hidden capture is never archived
create function public.bh_test_expire(p_id uuid) returns text language plpgsql as $$
declare
  v_file record;
begin
  if beachhero_private.expire_media_begin(p_id) <> 'marked' then return 'not marked'; end if;
  for v_file in select * from beachhero_private.expire_media_files(p_id) loop
    perform beachhero_private.expire_media_file_removed(p_id, v_file.object_id);
  end loop;
  return beachhero_private.expire_media_finish(p_id);
end $$;
grant execute on function public.bh_test_expire(uuid) to beachhero_sweeper;
update public.media set expires_at = now() - interval '1 minute'
  where id in ('66000000-0000-4000-8001-00000000000a', '66000000-0000-4000-8001-00000000000b');
set local role anon;
do $$ begin
  -- Past its date, not yet removed: no longer public, but its Shaka still counts.
  if public.bh_test_lifetime() <> 8 then raise exception 'FAIL: an expired, unremoved capture left the total'; end if;
end $$;
reset role;
set local role beachhero_sweeper;
do $$ begin
  if beachhero_private.expire_media_begin('66000000-0000-4000-8001-00000000000a') <> 'marked' then
    raise exception 'FAIL: CA not marked';
  end if;
end $$;
reset role;
set local role anon;
do $$ begin
  if public.bh_test_lifetime() <> 8 then raise exception 'FAIL: a marked capture changed the total'; end if;
end $$;
reset role;
set local role beachhero_sweeper;
do $$ begin
  if public.bh_test_expire('66000000-0000-4000-8001-00000000000a') <> 'expired'
     or public.bh_test_expire('66000000-0000-4000-8001-00000000000b') <> 'expired'
     or beachhero_private.expire_media_finish('66000000-0000-4000-8001-00000000000a') <> 'gone'
     or beachhero_private.expire_media_finish('66000000-0000-4000-8001-00000000000b') <> 'gone' then
    raise exception 'FAIL: expiry steps';
  end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from public.media where id in ('66000000-0000-4000-8001-00000000000a', '66000000-0000-4000-8001-00000000000b'))
     or exists (select 1 from beachhero_private.shaka_reactions
                where media_id in ('66000000-0000-4000-8001-00000000000a', '66000000-0000-4000-8001-00000000000b')) then
    raise exception 'FAIL: expired rows or their Shakas survived';
  end if;
  -- CA's single Shaka, as one number. CB expired hidden and added nothing.
  if (select array_agg(row(account_id, shakas)::text) from beachhero_private.profile_shaka_archive)
     <> array[row('66000000-0000-4000-8000-000000000001'::uuid, 1::bigint)::text] then
    raise exception 'FAIL: archive contents';
  end if;
end $$;
set local role anon;
do $$ begin
  if public.bh_test_lifetime() <> 8 then raise exception 'FAIL: expiry changed Lifetime Shakas (%)', public.bh_test_lifetime(); end if;
end $$;
reset role;

-- ---- 4. moderation and owner deletion
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"66000000-0000-4000-8000-000000000005"}', true);
do $$ begin
  perform public.hide_media('66000000-0000-4000-8001-000000000001', 'Synthetic moderation');
  -- C1 leaves; day 0 keeps the photo C4.
  if public.bh_test_lifetime() <> 6 or public.bh_test_window_clips() <> 3 or (public.bh_test_day(0)->>'clips')::int <> 1
     or (select jsonb_agg(a->>'id') from jsonb_array_elements(public.bh_test_day(0)->'available') a)
        <> jsonb_build_array('66000000-0000-4000-8001-000000000004') then
    raise exception 'FAIL: hiding a clip left its Shakas or itself in the activity (%)', public.bh_test_day(0);
  end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"66000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  perform public.begin_media_deletion('66000000-0000-4000-8001-000000000004');
  if public.bh_test_lifetime() <> 3 then raise exception 'FAIL: deleting a capture kept its Shakas (%)', public.bh_test_lifetime(); end if;
  if public.bh_test_window_clips() <> 2 or public.bh_test_day(0) is not null then
    raise exception 'FAIL: deleting the photo left it in the activity (% in the window)', public.bh_test_window_clips();
  end if;
end $$;
reset role;

-- ---- 5. a voter's account deletion drops their live Shakas; the archived number holds no account
select public.begin_account_deletion('66000000-0000-4000-8000-000000000002');
set local role anon;
do $$ begin
  -- V1's live Shaka on C2 goes (C1 hidden, C4 and C6 deleting). C3 (V2) and the archive (CA, V2) stay.
  if public.bh_test_lifetime() <> 2 then raise exception 'FAIL: after voter deletion %', public.bh_test_lifetime(); end if;
end $$;
reset role;

-- ---- 6. hidden profile, then owner account deletion
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"66000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.set_public_profile_hidden(true) <> 'saved' then raise exception 'FAIL: hide profile'; end if;
  if exists (select 1 from public.public_profile('tide_counter')) then
    raise exception 'FAIL: hidden profile still answered';
  end if;
  if public.set_public_profile_hidden(false) <> 'saved' then raise exception 'FAIL: restore profile'; end if;
  if public.bh_test_lifetime() <> 2 then
    raise exception 'FAIL: restoring the profile lost its total';
  end if;
end $$;
reset role;
select public.begin_account_deletion('66000000-0000-4000-8000-000000000001');
do $$ begin
  if exists (select 1 from beachhero_private.profile_shaka_archive) then
    raise exception 'FAIL: account deletion kept the archived total';
  end if;
end $$;
set local role anon;
do $$ begin
  if exists (select 1 from public.public_profile('tide_counter')) then raise exception 'FAIL: deleted account profile'; end if;
end $$;
reset role;
-- A capture the job finishes after the account deletion started is not archived again.
update public.media set published_at = now() - interval '45 days' where id = '66000000-0000-4000-8001-000000000003';
update public.media set expires_at = now() - interval '1 minute' where id = '66000000-0000-4000-8001-000000000003';
do $$ begin
  if public.bh_test_expire('66000000-0000-4000-8001-000000000003') <> 'expired'
     or exists (select 1 from beachhero_private.profile_shaka_archive) then
    raise exception 'FAIL: a deleting account was archived again';
  end if;
end $$;

select 'profile activity and Lifetime Shakas: all checks passed' as result;
rollback;
