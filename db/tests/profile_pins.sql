-- HERO-16: Pinned clips. Synthetic fixtures; one transaction, rolled back.
-- Actors: O owner (profile pin_owner), X another account, M moderator.
-- O's media: P1..P5 published clips, PH a published photo, PD a draft clip, PL a clip with no public copy.
-- X's media: PX a published clip.
begin;

insert into public.beaches (id, name) values ('pin-test', 'Pin test beach');
insert into auth.users (id, aud, role, email)
select id::uuid, 'authenticated', 'authenticated', 'pin-' || right(id, 1) || '@example.test'
from unnest(array['67000000-0000-4000-8000-000000000001', '67000000-0000-4000-8000-000000000002',
  '67000000-0000-4000-8000-000000000003']) as users(id);
update public.profiles set is_moderator = true where id = '67000000-0000-4000-8000-000000000003';

do $$ begin
  if has_table_privilege('anon', 'beachhero_private.profile_pins', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'beachhero_private.profile_pins', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('beachhero_media_reader', 'beachhero_private.profile_pins', 'SELECT')
    or has_function_privilege('anon', 'public.set_clip_pin(uuid,boolean)', 'EXECUTE')
    or has_function_privilege('anon', 'public.own_clip_pins()', 'EXECUTE')
    or has_function_privilege('authenticated', 'beachhero_private.clip_pinnable(uuid,uuid)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.set_clip_pin(uuid,boolean)', 'EXECUTE')
    or not has_function_privilege('anon', 'public.profile_pins(text)', 'EXECUTE')
  then raise exception 'FAIL: pin privilege boundary'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"67000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.save_public_profile('pin_owner', '') <> 'saved' then raise exception 'FAIL: fixture profile'; end if;
end $$;
reset role;

insert into public.media (id, owner_id, beach_id, captured_on, kind, content_type, storage_path, status, published_at, caption)
select id::uuid, owner::uuid, 'pin-test', date '2026-11-20', kind,
  case when kind = 'clip' then 'video/mp4' else 'image/jpeg' end,
  owner || '/' || id || case when kind = 'clip' then '.mp4' else '.jpg' end,
  state, case when state = 'published' then now() - interval '1 day' end, 'Pin ' || right(id, 2)
from (values
  ('67000000-0000-4000-8001-000000000001', '67000000-0000-4000-8000-000000000001', 'clip', 'published'),
  ('67000000-0000-4000-8001-000000000002', '67000000-0000-4000-8000-000000000001', 'clip', 'published'),
  ('67000000-0000-4000-8001-000000000003', '67000000-0000-4000-8000-000000000001', 'clip', 'published'),
  ('67000000-0000-4000-8001-000000000004', '67000000-0000-4000-8000-000000000001', 'clip', 'published'),
  ('67000000-0000-4000-8001-000000000005', '67000000-0000-4000-8000-000000000001', 'clip', 'published'),
  ('67000000-0000-4000-8001-0000000000a1', '67000000-0000-4000-8000-000000000001', 'photo', 'published'),
  ('67000000-0000-4000-8001-0000000000d1', '67000000-0000-4000-8000-000000000001', 'clip', 'draft'),
  ('67000000-0000-4000-8001-0000000000e1', '67000000-0000-4000-8000-000000000001', 'clip', 'published'),
  ('67000000-0000-4000-8001-0000000000f1', '67000000-0000-4000-8000-000000000002', 'clip', 'published')
) as fixtures(id, owner, kind, state);
insert into storage.objects (id, bucket_id, name, owner, metadata)
select ('67000000-0000-4000-8002-' || right(m.id::text, 12))::uuid, 'media', m.storage_path, m.owner_id,
  jsonb_build_object('size', 100, 'mimetype', m.content_type, 'eTag', '"x"')
from public.media m where m.id::text like '67000000-0000-4000-8001-%';
select pg_temp.bh_ready(id) from public.media
  where id::text like '67000000-0000-4000-8001-%' and status = 'published' and id <> '67000000-0000-4000-8001-0000000000e1';

create function public.bh_pin_test_ids() returns text language sql as $$
  select coalesce(string_agg(right(id::text, 2), ',' order by pinned_at desc, id desc), '') from public.profile_pins('pin_owner');
$$;
grant execute on function public.bh_pin_test_ids() to anon, authenticated;

-- ---- 1. writes are authorized: only the owner's eligible clips, at most three live pins
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  begin
    perform public.set_clip_pin('67000000-0000-4000-8001-000000000001', true);
    raise exception 'FAIL: a guest pinned';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"67000000-0000-4000-8000-000000000002"}', true);
do $$ begin
  if public.set_clip_pin('67000000-0000-4000-8001-000000000001', true) <> 'unavailable' then
    raise exception 'FAIL: another account pinned the owner''s clip';
  end if;
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"67000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.set_clip_pin('67000000-0000-4000-8001-0000000000a1', true) <> 'unavailable' then raise exception 'FAIL: pinned a photo'; end if;
  if public.set_clip_pin('67000000-0000-4000-8001-0000000000d1', true) <> 'unavailable' then raise exception 'FAIL: pinned a draft'; end if;
  if public.set_clip_pin('67000000-0000-4000-8001-0000000000e1', true) <> 'unavailable' then raise exception 'FAIL: pinned a clip with no public copy'; end if;
  if public.set_clip_pin('67000000-0000-4000-8001-0000000000f1', true) <> 'unavailable' then raise exception 'FAIL: pinned someone else''s clip'; end if;
  if public.set_clip_pin('67000000-0000-4000-8099-000000000000', true) <> 'unavailable' then raise exception 'FAIL: pinned an unknown id'; end if;
  if public.set_clip_pin('67000000-0000-4000-8001-000000000001', true) <> 'pinned'
     or public.set_clip_pin('67000000-0000-4000-8001-000000000002', true) <> 'pinned'
     or public.set_clip_pin('67000000-0000-4000-8001-000000000003', true) <> 'pinned'
     or public.set_clip_pin('67000000-0000-4000-8001-000000000001', true) <> 'pinned' then
    raise exception 'FAIL: pinning three clips';
  end if;
  if public.set_clip_pin('67000000-0000-4000-8001-000000000004', true) <> 'limit' then raise exception 'FAIL: a fourth pin'; end if;
  if (select count(*) from public.own_clip_pins()) <> 3 then raise exception 'FAIL: own pins'; end if;
end $$;
reset role;
-- Distinct pin times so the order is checked, not the tie-break.
update beachhero_private.profile_pins set pinned_at = now() - (interval '1 minute' * (10 - right(media_id::text, 1)::int));
do $$ begin
  if (select count(*) from beachhero_private.profile_pins) <> 3 then raise exception 'FAIL: pin rows'; end if;
end $$;

set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if public.bh_pin_test_ids() <> '03,02,01' then raise exception 'FAIL: guest pins %', public.bh_pin_test_ids(); end if;
  if (select array_agg(k order by k collate "C") from jsonb_object_keys(
        (select to_jsonb(p) from public.profile_pins('pin_owner') p limit 1)) k)
     <> array['beach','caption','captured_on','id','pinned_at'] then
    raise exception 'FAIL: pin payload keys';
  end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"67000000-0000-4000-8000-000000000002"}', true);
do $$ begin
  if public.bh_pin_test_ids() <> '03,02,01' then raise exception 'FAIL: other viewer pins'; end if;
  if exists (select 1 from public.own_clip_pins()) then raise exception 'FAIL: own pins leaked to another account'; end if;
  -- Another account's unpin touches nothing.
  perform public.set_clip_pin('67000000-0000-4000-8001-000000000001', false);
  if public.bh_pin_test_ids() <> '03,02,01' then raise exception 'FAIL: another account unpinned'; end if;
end $$;

-- ---- 2. stale pins drop out on read and free their slot
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"67000000-0000-4000-8000-000000000003"}', true);
do $$ begin
  perform public.hide_media('67000000-0000-4000-8001-000000000001', 'Synthetic moderation');
end $$;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"67000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.bh_pin_test_ids() <> '03,02' then raise exception 'FAIL: hidden pin still shown'; end if;
  if public.set_clip_pin('67000000-0000-4000-8001-000000000004', true) <> 'pinned' then
    raise exception 'FAIL: a hidden pin held a slot';
  end if;
  if exists (select 1 from public.own_clip_pins() where media_id = '67000000-0000-4000-8001-000000000001') then
    raise exception 'FAIL: the stale pin was kept';
  end if;
  perform public.begin_media_deletion('67000000-0000-4000-8001-000000000002');
end $$;
reset role;
update beachhero_private.profile_pins set pinned_at = now() where media_id = '67000000-0000-4000-8001-000000000004';
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ begin
  if public.bh_pin_test_ids() <> '04,03' then raise exception 'FAIL: deleting pin still shown (%)', public.bh_pin_test_ids(); end if;
end $$;
reset role;

-- Expiry: gone from reads the moment the date passes, and the row goes with the clip.
update public.media set published_at = now() - interval '40 days', expires_at = now() - interval '1 minute'
  where id = '67000000-0000-4000-8001-000000000003';
set local role anon;
do $$ begin
  if public.bh_pin_test_ids() <> '04' then raise exception 'FAIL: expired pin still shown'; end if;
end $$;
reset role;
set local role beachhero_sweeper;
do $$
declare
  v_file record;
begin
  if beachhero_private.expire_media_begin('67000000-0000-4000-8001-000000000003') <> 'marked' then raise exception 'FAIL: not marked'; end if;
  for v_file in select * from beachhero_private.expire_media_files('67000000-0000-4000-8001-000000000003') loop
    perform beachhero_private.expire_media_file_removed('67000000-0000-4000-8001-000000000003', v_file.object_id);
  end loop;
  if beachhero_private.expire_media_finish('67000000-0000-4000-8001-000000000003') <> 'expired' then raise exception 'FAIL: expiry'; end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from beachhero_private.profile_pins where media_id = '67000000-0000-4000-8001-000000000003') then
    raise exception 'FAIL: the pin outlived its clip';
  end if;
end $$;

-- ---- 3. unpin, hidden profile, account deletion
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"67000000-0000-4000-8000-000000000001"}', true);
do $$ begin
  if public.set_clip_pin('67000000-0000-4000-8001-000000000004', false) <> 'unpinned' then raise exception 'FAIL: unpin'; end if;
  if public.bh_pin_test_ids() <> '' then raise exception 'FAIL: unpinned clip still shown'; end if;
  if public.set_clip_pin('67000000-0000-4000-8001-000000000005', true) <> 'pinned' then raise exception 'FAIL: re-pin'; end if;
  if public.set_public_profile_hidden(true) <> 'saved' then raise exception 'FAIL: hide profile'; end if;
end $$;
do $$ begin
  if public.bh_pin_test_ids() <> '' then raise exception 'FAIL: a hidden profile showed pins'; end if;
  if public.set_public_profile_hidden(false) <> 'saved' then raise exception 'FAIL: restore profile'; end if;
end $$;
do $$ begin
  if public.bh_pin_test_ids() <> '05' then raise exception 'FAIL: restoring the profile lost its pins'; end if;
end $$;
reset role;
select public.begin_account_deletion('67000000-0000-4000-8000-000000000001');
do $$ begin
  if exists (select 1 from beachhero_private.profile_pins) then raise exception 'FAIL: account deletion kept pins'; end if;
end $$;
set local role authenticated;
do $$ begin
  if public.set_clip_pin('67000000-0000-4000-8001-000000000004', true) <> 'inactive' then
    raise exception 'FAIL: a deleting account pinned';
  end if;
end $$;
reset role;

select 'pinned clips: all checks passed' as result;
rollback;
